import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';

import { AccessService } from '../../../common/authz/access.service';
import { satisfiesOrgRole } from '../../../common/authz/org-role';
import { DatabaseService } from '../../../common/database/database.service';
import { Logger } from '../../../common/logger/logger.service';
import { SaveRawMaterialEditorDto } from '../dto/raw-material-editor.dto';
import { RawMaterialsService } from '../raw-materials.service';

import { MaterialStockPricesService } from './material-stock-prices.service';

import type { RequiredOrgRole } from '../../../common/authz/authz-policy';

export const EDITOR_SAVE_ROLE: RequiredOrgRole = 'admin';

const SHARED_CATALOG_REFUSAL =
  "This is a shared catalog material: every organization's costs use it, so it cannot be edited. Use Add Material to create your own.";
const OTHER_ORGANIZATION_REFUSAL = 'This material belongs to another organization.';
const ROLE_REFUSAL = `Editing a material needs the ${EDITOR_SAVE_ROLE} role in your organization.`;

@Injectable()
export class RawMaterialEditorService {
  constructor(
    private readonly database: DatabaseService,
    private readonly logger: Logger,
    private readonly rawMaterials: RawMaterialsService,
    private readonly stockPrices: MaterialStockPricesService,
    private readonly access: AccessService,
  ) {}

  async load(
    id: string,
    userId: string,
    accessToken: string,
    organizationId: string | undefined,
  ) {
    const [material, properties, stockPrices, owner, role] = await Promise.all([
      this.rawMaterials.findOne(id, userId, accessToken),
      this.rawMaterials.getProperties(id, accessToken),
      this.stockPrices.listForMaterial(id, accessToken),
      this.ownerOf(id, accessToken),
      this.access.organizationRole(userId, accessToken),
    ]);
    const readOnlyReason = satisfiesOrgRole(role, EDITOR_SAVE_ROLE)
      ? editRefusal(owner, organizationId)
      : ROLE_REFUSAL;
    return {
      material,
      properties,
      stockPrices,
      stockForms: this.stockPrices.stockForms(),
      editable: readOnlyReason === null,
      readOnlyReason,
    };
  }

  private async ownerOf(id: string, accessToken: string): Promise<string | null> {
    const { data, error } = await this.database
      .getClient(accessToken)
      .from('raw_materials')
      .select('organization_id')
      .eq('id', id)
      .single();
    if (error || !data)
      throw new NotFoundException(`Raw material with ID ${id} not found`);
    const organizationId: unknown = data.organization_id;
    return typeof organizationId === 'string' ? organizationId : null;
  }

  async save(
    id: string,
    dto: SaveRawMaterialEditorDto,
    userId: string,
    accessToken: string,
    organizationId: string | undefined,
  ) {
    await this.rawMaterials.findOne(id, userId, accessToken);
    assertCanEditMaterial(await this.ownerOf(id, accessToken), organizationId);

    const changedPrices = changedStockPrices(
      await this.stockPrices.listForMaterial(id, accessToken),
      dto.stockPrices,
    );
    if (changedPrices.length > 0) {
      throw new ForbiddenException(
        `Stock prices are shared across organizations and cannot be changed here (${changedPrices.join(', ')}).`,
      );
    }

    const known = new Set(
      (await this.rawMaterials.getProperties(id, accessToken)).map((p) => p.propertyKey),
    );
    const unknown = dto.properties.map((p) => p.propertyKey).filter((k) => !known.has(k));
    if (unknown.length > 0)
      throw new BadRequestException(`Material has no property: ${unknown.join(', ')}`);

    const db = this.database.getPrivilegedClient(
      'raw-material-editor: transactional save after organization ownership check',
    );
    const { error } = await db.rpc('save_raw_material_editor', {
      p_material_id: id,
      p_core: dto.core,
      p_properties: dto.properties,
      p_stock_prices: [],
    });
    if (error) {
      if (error.code === 'P0002') throw new NotFoundException(error.message);
      throw new InternalServerErrorException(`Failed to save material: ${error.message}`);
    }
    this.logger.log(
      `Raw material ${id} saved: ${dto.properties.length} property value(s), ${dto.stockPrices.length} stock price(s)`,
      'RawMaterialEditorService',
    );
    return this.load(id, userId, accessToken, organizationId);
  }
}

export function editRefusal(
  materialOrganizationId: string | null | undefined,
  callerOrganizationId: string | undefined,
): string | null {
  if (materialOrganizationId === null || materialOrganizationId === undefined)
    return SHARED_CATALOG_REFUSAL;
  if (!callerOrganizationId || materialOrganizationId !== callerOrganizationId)
    return OTHER_ORGANIZATION_REFUSAL;
  return null;
}

export function assertCanEditMaterial(
  materialOrganizationId: string | null | undefined,
  callerOrganizationId: string | undefined,
): void {
  const refusal = editRefusal(materialOrganizationId, callerOrganizationId);
  if (refusal) throw new ForbiddenException(refusal);
}

export function changedStockPrices(
  current: readonly { stockForm: string; location: string; pricePerKg: number }[],
  submitted: readonly { stockForm: string; location: string; pricePerKg: number }[],
): string[] {
  const stored = new Map(
    current.map((c) => [`${c.stockForm}|${c.location}`, c.pricePerKg]),
  );
  return submitted
    .filter((p) => {
      const was = stored.get(`${p.stockForm}|${p.location}`);
      return (
        was === undefined ||
        Math.abs(was - p.pricePerKg) > 1e-9 * Math.max(1, Math.abs(was))
      );
    })
    .map((p) => `${p.stockForm} @ ${p.location}`);
}
