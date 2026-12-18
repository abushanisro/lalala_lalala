export interface PlateNest {
  partsPerPlate: number;
  along: number;
  across: number;
  rotated: boolean;
}

export function gridNest(
  plate: { lengthMm: number; widthMm: number },
  cell: { lengthMm: number; widthMm: number },
  gapMm: number,
  edgeMm: number,
): PlateNest {
  const fit = (sideMm: number, partMm: number) =>
    Math.max(0, Math.floor((sideMm - 2 * edgeMm + gapMm + 1e-9) / (partMm + gapMm)));
  const lay = (alongMm: number, acrossMm: number, rotated: boolean): PlateNest => {
    const along = fit(plate.lengthMm, alongMm);
    const across = fit(plate.widthMm, acrossMm);
    return { partsPerPlate: along * across, along, across, rotated };
  };
  const straight = lay(cell.lengthMm, cell.widthMm, false);
  const turned = lay(cell.widthMm, cell.lengthMm, true);
  return turned.partsPerPlate > straight.partsPerPlate ? turned : straight;
}
