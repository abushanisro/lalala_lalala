'use client';

import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { Suspense, useState, useEffect, useCallback, Component } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Loader2, Download, RotateCcw, AlertTriangle, FileText, Upload } from '@/components/ui/icons';
import { OriginalDownloadLink } from '@/components/ui/original-download-link';
import type { PmiReviewProps } from '@/components/viewer/pmi-review-list';
import { apiClient, ApiError } from '@/lib/api/client';
import { modelPreviewApi, modelPreviewKey, useModelPreview } from '@/lib/api/model-preview';
import type { ToolpathOverlay } from '@/lib/cam/nc-programs';
import type { AnnotationSource } from '@/lib/features/dimension-annotations';
import { modelFileKind } from '@/lib/models/model-view';
import type { FlatPatternBlank } from '@/lib/types/manufacturing';
import { isWebGLAvailable } from '@/lib/utils/webgl';

import type { ReactNode } from 'react';


/**
 * Production-Ready 3D Model Viewer
 *
 * Industry Standards 2025-2026:
 * - Dynamic imports for code splitting
 * - Error boundaries for graceful failures
 * - Progressive enhancement
 * - Accessibility support
 * - Performance optimized
 */

// Error Boundary for WebGL context issues
class ErrorBoundary extends Component<
  { children: ReactNode; onError: (error: string) => void },
  { hasError: boolean }
> {
  constructor(props: { children: ReactNode; onError: (error: string) => void }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override componentDidCatch(error: Error) {
    console.error('WebGL Error:', error);
    const message = error.message.includes('WebGL') 
      ? 'WebGL context lost. Your graphics card may be experiencing issues.'
      : `3D rendering error: ${error.message}`;
    this.props.onError(message);
  }

  override render() {
    if (this.state.hasError) {
      return null; // Let parent handle error display
    }
    return this.props.children;
  }
}

// Professional eDrawings-Style CAD Viewer
const EDrawingsViewer = dynamic(
  () => import('./edrawings-viewer').then((mod) => mod.EDrawingsViewer),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center bg-[#2d2d2d]">
        <div className="text-center text-white">
          <Loader2 className="h-12 w-12 mx-auto mb-3 animate-spin" />
          <p className="text-sm font-medium">Initializing 3D viewer...</p>
          <p className="text-xs text-gray-300 mt-1">Loading WebGL engine</p>
        </div>
      </div>
    ),
  }
);

/**
 * The picture of the part, shown over the viewer from the first moment until the model itself is drawn: the viewer's code, the
 * mesh's download and its reading all take a while, and until now that while was a spinner on an empty stage. The picture was
 * drawn on the server from the same mesh, from the direction the viewer opens in, so the model takes its place without a jump.
 * It never takes a click: the viewer underneath stays usable the moment it is ready.
 */
function ModelPoster({ url, name, gone }: { url: string; name: string; gone: boolean }) {
  return (
    <div
      aria-hidden={gone}
      className={`absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-[#e6f0e7] pointer-events-none transition-opacity duration-300 ${gone ? 'opacity-0' : 'opacity-100'}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a signed link to the store: next/image cannot optimise it */}
      <img src={url} alt={`Picture of ${name}`} className="max-h-[62%] max-w-[78%] object-contain" draggable={false} />
      <div className="flex items-center gap-2 rounded-full border border-[#c4cfc6] bg-white/80 px-3 py-1 text-xs font-medium text-[#1f2d3a]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Loading 3D model...
      </div>
    </div>
  );
}

/** How long the picture may cover the viewer at most: a load that never reports its end must not hide the viewer for good. */
const POSTER_LONGEST_MS = 45_000;

// Manufacturing Feature Interface
interface ManufacturingFeature {
  id: string;
  type: 'hole' | 'pocket' | 'slot' | 'boss' | 'rib' | 'thin_wall' | 'overhang' | 'undercut';
  position: { x: number; y: number; z: number };
  dimensions: { length?: number; width?: number; diameter?: number; depth?: number };
  manufacturingProcess: string;
  cycleTime: number;
  tooling: string[];
  warnings: string[];
  aiRecommendations: string[];
}

// Feature Graph v2 occurrence highlighting
interface FaceMapEntry {
  face_id: number;
  tri_start: number;
  tri_count: number;
}
interface FeatureOccurrenceHL {
  centroid: [number, number, number];
  face_ids: number[];
}
interface FeatureNodeV2HL {
  id: string;
  feature_type: string;
  occurrences: FeatureOccurrenceHL[];
  bbox_centered?: { x_min: number; x_max: number; y_min: number; y_max: number };
  diameter_mm?: number;
  radius_mm?: number;
  centroidFromFaces?: boolean;
}

interface ModelViewerProps {
  fileUrl: string;
  fileName: string;
  fileType: string;
  bomItemId?: string; // For triggering conversion
  isExploded?: boolean; // For exploded view
  explodeDistance?: number; // Distance multiplier for explosion (0-100)
  onMeasurements?: (data: {
    volume: number;
    dimensions: { x: number; y: number; z: number };
    surfaceArea: number;
  }) => void;
  manufacturingFeatures?: ManufacturingFeature[];
  selectedFeature?: ManufacturingFeature | null;
  onFeatureSelect?: (feature: ManufacturingFeature | null) => void;
  showFeatures?: boolean;
  // BOM Integration Props
  selectedBOMItems?: any[]; // Selected BOM items for highlighting (multiple selection)
  showOnlySelected?: boolean; // Show only the selected parts
  hoveredBOMItem?: any; // Hovered BOM item for highlighting
  onPartsDetected?: (parts: any[]) => void; // Callback when parts are detected from CAD analysis
  dfmAnalysisData?: any; // DFM analysis data for showing recommendations in Properties panel
  cameraPreset?: 'top' | 'front' | 'right' | 'isometric' | null;
  onScreenshotReady?: (dataUrl: string) => void;
  highlightOccurrences?: FeatureNodeV2HL | null;
  selectedOccurrenceIndex?: number | null;
  /** Shown beside the last click on the model, in place of the highlight's name-and-count label (forwarded to EDrawingsViewer). */
  selectionDetail?: ReactNode;
  /** A plain click on a model with no face map (forwarded to EDrawingsViewer). */
  onModelPickWithoutFaces?: () => void;
  onOccurrenceSelect?: (index: number | null) => void;
  /** A plain click on the empty space around the model (forwarded to EDrawingsViewer). */
  onEmptySpaceClick?: () => void;
  faceMap?: FaceMapEntry[] | null;
  /** The part's stored feature graph, for the diameter / radius callouts (needs faceMap). */
  annotationSource?: AnnotationSource | null;
  /** Engineer review of decoded PMI values (records, permission, action). */
  pmiReview?: PmiReviewProps | null;
  sheetThickness?: number;
  dfmOccurrenceScores?: { occurrenceIndex: number; riskLevel: string }[];
  /** B-Rep face id under a plain click (via faceMap) — forwarded to EDrawingsViewer. */
  onBrepFacePick?: (faceId: number, pick?: { additive: boolean }) => void;
  /** Override the amber group-face highlight color — used for operation-specific visualization */
  highlightColor?: string;
  /** Real setup-axis directions to draw as arrows. */
  setupAxes?: [number, number, number][];
  /** An NC program's toolpath to draw over the model (forwarded to EDrawingsViewer). */
  toolpath?: ToolpathOverlay | null;
  /** Nest toolbar toggle (visualization only) — order quantity + the sheet already selected by the existing cost-authoritative nesting result. */
  nestQuantity?: number | undefined;
  nestSheetWidthMm?: number | undefined;
  nestSheetLengthMm?: number | undefined;
  nestKerfMm?: number | undefined;
  nestKerfSource?: string | undefined;
  nestEdgeMarginMm?: number | undefined;
  nestSheetSource?: string | undefined;
  nestCandidateSheets?: { widthMm: number; lengthMm: number; source: string }[] | undefined;
  nestMaterialLabel?: string | undefined;
  nestGradeLabel?: string | undefined;
  processConflict?: string | null | undefined;
  /** Flat Pattern toolbar toggle (visualization only) — the real unfolded 2D outline for this part. */
  flatPatternPartName?: string | undefined;
  flatPatternOutlinePointsMm?: number[][] | undefined;
  flatPatternHolesMm?: { cx_mm: number; cy_mm: number; diameter_mm: number }[] | undefined;
  flatPatternOutlineSource?: 'wire_walk' | 'unavailable' | undefined;
  flatPatternBoundingLengthMm?: number | undefined;
  flatPatternBoundingWidthMm?: number | undefined;
  flatPatternCutLengthMm?: number | undefined;
  flatPatternBendCount?: number | undefined;
  flatPatternHoleCount?: number | undefined;
  flatPatternPierceCount?: number | undefined;
  flatPatternBlanks?: FlatPatternBlank[] | undefined;
  flatPatternAreaMm2?: number | undefined;
}

export function ModelViewer({
  fileUrl,
  fileName,
  fileType,
  bomItemId,
  isExploded = false,
  explodeDistance = 50,
  onMeasurements,
  manufacturingFeatures,
  selectedFeature,
  onFeatureSelect,
  showFeatures,
  selectedBOMItems,
  showOnlySelected = false,
  hoveredBOMItem,
  onPartsDetected,
  dfmAnalysisData,
  cameraPreset,
  onScreenshotReady,
  highlightOccurrences,
  selectedOccurrenceIndex,
  selectionDetail,
  onModelPickWithoutFaces,
  onOccurrenceSelect,
  onEmptySpaceClick,
  faceMap,
  annotationSource,
  pmiReview,
  sheetThickness,
  dfmOccurrenceScores,
  onBrepFacePick,
  highlightColor,
  setupAxes,
  toolpath,
  nestQuantity,
  nestSheetWidthMm,
  nestSheetLengthMm,
  nestKerfMm,
  nestKerfSource,
  nestEdgeMarginMm,
  nestSheetSource,
  nestCandidateSheets,
  nestMaterialLabel,
  nestGradeLabel,
  processConflict,
  flatPatternPartName,
  flatPatternOutlinePointsMm,
  flatPatternHolesMm,
  flatPatternOutlineSource,
  flatPatternBoundingLengthMm,
  flatPatternBoundingWidthMm,
  flatPatternCutLengthMm,
  flatPatternBendCount,
  flatPatternHoleCount,
  flatPatternPierceCount,
  flatPatternBlanks,
  flatPatternAreaMm2,
}: ModelViewerProps) {
  const [error, setError] = useState<string | null>(null);
  const [viewerKey, setViewerKey] = useState(0);
  const [webglSupported, setWebglSupported] = useState<boolean | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isAdding2d, setIsAdding2d] = useState(false);
  const [modelSettled, setModelSettled] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    setWebglSupported(isWebGLAvailable());
  }, []);

  const fileExt = fileType.toLowerCase().replace(/^\.+/, '');

  // Check actual file URL extension (backend may have converted STEP to STL)
  // Remove query string first, then extract extension
  const urlPath = fileUrl.split('?')[0] || fileUrl;
  const actualFileExt = urlPath.toLowerCase().split('.').pop() || fileExt;

  // Check if format is supported for interactive viewing
  const isSTL = fileExt === 'stl' || actualFileExt === 'stl';
  const isOBJ = fileExt === 'obj' || actualFileExt === 'obj';
  const isInteractiveSupported = ['stl', 'obj'].includes(actualFileExt) || ['stl', 'obj'].includes(fileExt);
  const isOriginalSTEP = ['step', 'stp', 'iges', 'igs', 'sldprt'].includes(fileExt);
  const isConvertedToSTL = isOriginalSTEP && actualFileExt === 'stl';
  // More robust STL detection - check filename, fileType, and URL
  const isSTLFromFilename = fileName.toLowerCase().includes('.stl');
  const isSTLFromFileType = fileType.toLowerCase().includes('stl');
  const isMeshFile = isSTL || isOBJ || isConvertedToSTL || isSTLFromFilename || isSTLFromFileType;

  // The part's model as the server has prepared it for viewing. Every stored model is prepared by itself (its mesh, its picture);
  // this only reads where that stands, again and again while it is under way. Nothing is converted from here.
  const preview = useModelPreview(bomItemId).data;
  // The part still shows its CAD file (a model stored a moment ago): the mesh to draw is the prepared one, once it is ready.
  const awaitingMesh = !isMeshFile && (isOriginalSTEP || modelFileKind(urlPath) === 'cad');
  const preparedUrl = awaitingMesh && preview?.status === 'ready' ? preview.modelUrl : undefined;
  const viewerUrl = preparedUrl ?? fileUrl;
  const viewerName = preparedUrl ? (preview?.fileName ?? fileName) : fileName;
  const shouldShow3DViewer = isMeshFile || !!preparedUrl;
  const posterUrl = preview?.status === 'ready' ? preview.posterUrl : undefined;

  // The picture gives way when the model is drawn (or failed to load), and at the latest after POSTER_LONGEST_MS.
  const onModelSettled = useCallback(() => { setModelSettled(true); }, []);
  useEffect(() => {
    setModelSettled(false);
    const latest = setTimeout(() => { setModelSettled(true); }, POSTER_LONGEST_MS);
    return () => { clearTimeout(latest); };
  }, [viewerUrl, viewerKey]);

  /** Another try of a model that could not be prepared. The answer (waiting again) restarts the asking by itself. */
  const handleRetryPreparing = async () => {
    if (!bomItemId) return;
    setIsRetrying(true);
    try {
      queryClient.setQueryData(modelPreviewKey(bomItemId), await modelPreviewApi.retry(bomItemId));
    } catch (retryError) {
      toast.error(retryError instanceof ApiError ? retryError.getUserMessage() : 'The model could not be queued again. Try once more in a moment.');
    } finally {
      setIsRetrying(false);
    }
  };

  /** Keeps a document as the part's 2D file (POST /bom-items/:id/files): what an entry with no 3D shape (a specification) has. */
  const handleAdd2d = async (file: File | undefined) => {
    if (!bomItemId || !file) return;
    setIsAdding2d(true);
    try {
      const form = new FormData();
      form.append('file2d', file);
      await apiClient.uploadFiles(`/bom-items/${bomItemId}/files`, form);
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
      toast.success(`${file.name} is kept with this entry. Open its 2D tab to see it.`);
    } catch (addError) {
      toast.error(addError instanceof ApiError ? addError.getUserMessage() : 'The document could not be added. Try once more in a moment.');
    } finally {
      setIsAdding2d(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    setViewerKey(prev => prev + 1);
  };

  const renderWebGLUnavailable = () => (
    <div className="relative h-full min-h-[400px] border rounded-lg overflow-hidden bg-muted/20 flex items-center justify-center p-8">
      <div className="text-center max-w-md">
        <div className="h-16 w-16 mx-auto mb-4 rounded-full bg-destructive/10 flex items-center justify-center">
          <AlertTriangle className="h-8 w-8 text-destructive" />
        </div>
        <h3 className="text-lg font-semibold mb-2">3D preview unavailable</h3>
        <p className="text-sm text-muted-foreground mb-4">
          This browser or environment can&apos;t create a WebGL context (hardware
          acceleration may be disabled, or you&apos;re on a sandboxed/remote
          session). Download the file to view it in CAD software instead.
        </p>
        <Button asChild>
          <OriginalDownloadLink fileUrl={fileUrl} bomItemId={bomItemId}>
            <Download className="h-4 w-4 mr-2" />
            Download {fileExt.toUpperCase()}
          </OriginalDownloadLink>
        </Button>
      </div>
    </div>
  );

  // Priority check: Always show 3D viewer for STL/OBJ files regardless of other conditions
  if (shouldShow3DViewer) {
    if (webglSupported === false) {
      return renderWebGLUnavailable();
    }
    return (
      <div className="h-full relative overflow-hidden">
        <Suspense fallback={
          <div className="h-full w-full flex items-center justify-center bg-[#4a4a4a]">
            <div className="text-center text-white">
              <Loader2 className="h-12 w-12 mx-auto mb-3 animate-spin" />
              <p className="text-sm font-medium">Loading 3D model...</p>
            </div>
          </div>
        }>
          <ErrorBoundary onError={setError}>
            <EDrawingsViewer
              key={viewerKey}
              fileUrl={viewerUrl}
              fileName={viewerName}
              onModelSettled={onModelSettled}
              isExploded={isExploded}
              explodeDistance={explodeDistance}
              {...(onMeasurements ? { onMeasurements } : {})}
              {...(manufacturingFeatures !== undefined ? { manufacturingFeatures } : {})}
              {...(selectedFeature !== undefined ? { selectedFeature } : {})}
              {...(onFeatureSelect ? { onFeatureSelect } : {})}
              {...(showFeatures !== undefined ? { showFeatures } : {})}
              {...(selectedBOMItems !== undefined ? { selectedBOMItems } : {})}
              {...(showOnlySelected !== undefined ? { showOnlySelected } : {})}
              {...(hoveredBOMItem !== undefined ? { hoveredBOMItem } : {})}
              {...(onPartsDetected ? { onPartsDetected } : {})}
              {...(dfmAnalysisData !== undefined ? { dfmAnalysisData } : {})}
              {...(cameraPreset !== undefined ? { cameraPreset } : {})}
              {...(onScreenshotReady ? { onScreenshotReady } : {})}
              {...(highlightOccurrences !== undefined ? { highlightOccurrences } : {})}
              {...(selectedOccurrenceIndex !== undefined ? { selectedOccurrenceIndex } : {})}
              {...(selectionDetail !== undefined ? { selectionDetail } : {})}
              {...(onModelPickWithoutFaces ? { onModelPickWithoutFaces } : {})}
              {...(onOccurrenceSelect ? { onOccurrenceSelect } : {})}
              {...(onEmptySpaceClick ? { onEmptySpaceClick } : {})}
              {...(faceMap !== undefined ? { faceMap } : {})}
              {...(annotationSource !== undefined ? { annotationSource } : {})}
              {...(pmiReview ? { pmiReview } : {})}
              {...(sheetThickness !== undefined ? { sheetThickness } : {})}
              {...(dfmOccurrenceScores !== undefined ? { dfmOccurrenceScores } : {})}
              {...(onBrepFacePick ? { onBrepFacePick } : {})}
              {...(highlightColor !== undefined ? { highlightColor } : {})}
              {...(setupAxes !== undefined ? { setupAxes } : {})}
              {...(toolpath ? { toolpath } : {})}
              {...(bomItemId ? { bomItemId } : {})}
              {...(nestQuantity !== undefined ? { nestQuantity } : {})}
              {...(nestSheetWidthMm !== undefined ? { nestSheetWidthMm } : {})}
              {...(nestSheetLengthMm !== undefined ? { nestSheetLengthMm } : {})}
              {...(nestKerfMm !== undefined ? { nestKerfMm } : {})}
              {...(nestKerfSource !== undefined ? { nestKerfSource } : {})}
              {...(nestEdgeMarginMm !== undefined ? { nestEdgeMarginMm } : {})}
              {...(nestSheetSource !== undefined ? { nestSheetSource } : {})}
              {...(nestCandidateSheets !== undefined ? { nestCandidateSheets } : {})}
              {...(nestMaterialLabel !== undefined ? { nestMaterialLabel } : {})}
              {...(nestGradeLabel !== undefined ? { nestGradeLabel } : {})}
              {...(processConflict !== undefined ? { processConflict } : {})}
              {...(flatPatternPartName !== undefined ? { flatPatternPartName } : {})}
              {...(flatPatternOutlinePointsMm !== undefined ? { flatPatternOutlinePointsMm } : {})}
              {...(flatPatternHolesMm !== undefined ? { flatPatternHolesMm } : {})}
              {...(flatPatternOutlineSource !== undefined ? { flatPatternOutlineSource } : {})}
              {...(flatPatternBoundingLengthMm !== undefined ? { flatPatternBoundingLengthMm } : {})}
              {...(flatPatternBoundingWidthMm !== undefined ? { flatPatternBoundingWidthMm } : {})}
              {...(flatPatternCutLengthMm !== undefined ? { flatPatternCutLengthMm } : {})}
              {...(flatPatternBendCount !== undefined ? { flatPatternBendCount } : {})}
              {...(flatPatternHoleCount !== undefined ? { flatPatternHoleCount } : {})}
              {...(flatPatternPierceCount !== undefined ? { flatPatternPierceCount } : {})}
              {...(flatPatternBlanks !== undefined ? { flatPatternBlanks } : {})}
              {...(flatPatternAreaMm2 !== undefined ? { flatPatternAreaMm2 } : {})}
            />
          </ErrorBoundary>
        </Suspense>

        {/* The part's picture, until the model itself is drawn */}
        {posterUrl && !error && <ModelPoster url={posterUrl} name={viewerName} gone={modelSettled} />}

        {/* Error Overlay */}
        {error && (
          <div className="absolute inset-0 bg-background/95 backdrop-blur-xs flex items-center justify-center p-6 z-50">
            <div className="text-center max-w-md">
              <div className="h-16 w-16 mx-auto mb-4 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="h-8 w-8 text-warning" />
              </div>
              <h3 className="text-lg font-semibold mb-2">Failed to load 3D model</h3>
              <p className="text-sm text-muted-foreground mb-4">{error}</p>
              <div className="flex gap-2 justify-center">
                <Button variant="outline" onClick={handleRetry}>
                  <RotateCcw className="h-4 w-4 mr-2" />
                  Retry
                </Button>
                <Button asChild>
                  <OriginalDownloadLink fileUrl={fileUrl} bomItemId={bomItemId}>
                    <Download className="h-4 w-4 mr-2" />
                    Download File
                  </OriginalDownloadLink>
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // A CAD file whose mesh is not drawn yet. It is prepared on the server by itself: this says where that stands, and the model
  // takes this panel's place the moment it is ready (shouldShow3DViewer above). There is nothing to click.
  if (awaitingMesh) {
    // No part to ask about, or a format no browser or engine here draws: the file can only be downloaded.
    const downloadOnly = !bomItemId || preview?.status === 'none';
    const failed = preview?.status === 'failed';
    // A file with no 3D shape at all (a specification listed in an assembly): nothing to try again; its 2D document is what it has.
    const noShape = failed && preview.noShape === true;
    return (
      <div className="relative h-full min-h-[400px] border rounded-lg overflow-hidden bg-linear-to-br from-muted/30 via-muted/10 to-background">
        <div className="absolute inset-0 flex flex-col items-center justify-center p-8 text-center">
          {/* File Info */}
          <div className="mb-6 space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-primary/10 border border-primary/20">
              <span className="text-xs font-mono font-semibold text-primary uppercase">{fileExt}</span>
              <span className="text-xs text-muted-foreground">CAD File</span>
            </div>
            <h3 className="text-lg font-semibold text-foreground max-w-md truncate">
              {fileName}
            </h3>
          </div>

          {/* Where the 3D view stands */}
          {noShape ? (
            <div role="status" className="mb-5 flex max-w-md flex-col items-center gap-2">
              <FileText className="h-6 w-6 text-primary" />
              <p className="text-sm font-medium text-foreground">Specification · no 3D model</p>
              <p className="text-sm text-muted-foreground">{preview.message}</p>
            </div>
          ) : failed ? (
            <div role="alert" className="mb-5 flex max-w-md flex-col items-center gap-2">
              <AlertTriangle className="h-6 w-6 text-warning" />
              <p className="text-sm font-medium text-foreground">The 3D view could not be prepared</p>
              <p className="text-sm text-muted-foreground">{preview.message}</p>
            </div>
          ) : !downloadOnly && (
            <div role="status" aria-live="polite" className="mb-5 flex max-w-md flex-col items-center gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <p className="text-sm font-medium text-foreground">Preparing the 3D view</p>
              <p className="text-sm text-muted-foreground">
                This happens by itself. The model opens here as soon as it is ready.
              </p>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3">
            {noShape && bomItemId && (
              <Button size="lg" className="gap-2" asChild disabled={isAdding2d}>
                <label className="cursor-pointer">
                  {isAdding2d ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  Add 2D document
                  <input
                    type="file"
                    className="sr-only"
                    accept=".pdf,.png,.jpg,.jpeg"
                    disabled={isAdding2d}
                    onChange={(e) => { void handleAdd2d(e.target.files?.[0]); e.target.value = ''; }}
                  />
                </label>
              </Button>
            )}
            {failed && !noShape && bomItemId && (
              <Button size="lg" className="gap-2" onClick={() => { void handleRetryPreparing(); }} disabled={isRetrying}>
                {isRetrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                Try again
              </Button>
            )}
            <Button
              size="lg"
              variant="outline"
              className="gap-2"
              asChild
            >
              <OriginalDownloadLink fileUrl={fileUrl} bomItemId={bomItemId}>
                <Download className="h-4 w-4" />
                Download {fileExt.toUpperCase()}
              </OriginalDownloadLink>
            </Button>
          </div>

          {downloadOnly && (
            <p className="text-xs text-muted-foreground mt-4">
              Download to view in professional CAD software
            </p>
          )}
        </div>
      </div>
    );
  }

  // Interactive 3D Viewer (STL/OBJ)
  if (isInteractiveSupported) {
    if (webglSupported === false) {
      return renderWebGLUnavailable();
    }
    return (
      <div className="h-full relative overflow-hidden">
        <Suspense fallback={
          <div className="h-full w-full flex items-center justify-center bg-[#4a4a4a]">
            <div className="text-center text-white">
              <Loader2 className="h-12 w-12 mx-auto mb-3 animate-spin" />
              <p className="text-sm font-medium">Loading 3D model...</p>
            </div>
          </div>
        }>
          <ErrorBoundary onError={setError}>
            <EDrawingsViewer
              key={viewerKey}
              fileUrl={viewerUrl}
              fileName={viewerName}
              onModelSettled={onModelSettled}
              isExploded={isExploded}
              explodeDistance={explodeDistance}
              {...(onMeasurements ? { onMeasurements } : {})}
              {...(manufacturingFeatures !== undefined ? { manufacturingFeatures } : {})}
              {...(selectedFeature !== undefined ? { selectedFeature } : {})}
              {...(onFeatureSelect ? { onFeatureSelect } : {})}
              {...(showFeatures !== undefined ? { showFeatures } : {})}
              {...(selectedBOMItems !== undefined ? { selectedBOMItems } : {})}
              {...(showOnlySelected !== undefined ? { showOnlySelected } : {})}
              {...(hoveredBOMItem !== undefined ? { hoveredBOMItem } : {})}
              {...(onPartsDetected ? { onPartsDetected } : {})}
              {...(dfmAnalysisData !== undefined ? { dfmAnalysisData } : {})}
              {...(cameraPreset !== undefined ? { cameraPreset } : {})}
              {...(onScreenshotReady ? { onScreenshotReady } : {})}
              {...(highlightOccurrences !== undefined ? { highlightOccurrences } : {})}
              {...(selectedOccurrenceIndex !== undefined ? { selectedOccurrenceIndex } : {})}
              {...(selectionDetail !== undefined ? { selectionDetail } : {})}
              {...(onModelPickWithoutFaces ? { onModelPickWithoutFaces } : {})}
              {...(onOccurrenceSelect ? { onOccurrenceSelect } : {})}
              {...(onEmptySpaceClick ? { onEmptySpaceClick } : {})}
              {...(faceMap !== undefined ? { faceMap } : {})}
              {...(annotationSource !== undefined ? { annotationSource } : {})}
              {...(pmiReview ? { pmiReview } : {})}
              {...(sheetThickness !== undefined ? { sheetThickness } : {})}
              {...(dfmOccurrenceScores !== undefined ? { dfmOccurrenceScores } : {})}
              {...(onBrepFacePick ? { onBrepFacePick } : {})}
              {...(highlightColor !== undefined ? { highlightColor } : {})}
              {...(setupAxes !== undefined ? { setupAxes } : {})}
              {...(toolpath ? { toolpath } : {})}
              {...(bomItemId ? { bomItemId } : {})}
              {...(nestQuantity !== undefined ? { nestQuantity } : {})}
              {...(nestSheetWidthMm !== undefined ? { nestSheetWidthMm } : {})}
              {...(nestSheetLengthMm !== undefined ? { nestSheetLengthMm } : {})}
              {...(nestKerfMm !== undefined ? { nestKerfMm } : {})}
              {...(nestKerfSource !== undefined ? { nestKerfSource } : {})}
              {...(nestEdgeMarginMm !== undefined ? { nestEdgeMarginMm } : {})}
              {...(nestSheetSource !== undefined ? { nestSheetSource } : {})}
              {...(nestCandidateSheets !== undefined ? { nestCandidateSheets } : {})}
              {...(nestMaterialLabel !== undefined ? { nestMaterialLabel } : {})}
              {...(nestGradeLabel !== undefined ? { nestGradeLabel } : {})}
              {...(processConflict !== undefined ? { processConflict } : {})}
              {...(flatPatternPartName !== undefined ? { flatPatternPartName } : {})}
              {...(flatPatternOutlinePointsMm !== undefined ? { flatPatternOutlinePointsMm } : {})}
              {...(flatPatternHolesMm !== undefined ? { flatPatternHolesMm } : {})}
              {...(flatPatternOutlineSource !== undefined ? { flatPatternOutlineSource } : {})}
              {...(flatPatternBoundingLengthMm !== undefined ? { flatPatternBoundingLengthMm } : {})}
              {...(flatPatternBoundingWidthMm !== undefined ? { flatPatternBoundingWidthMm } : {})}
              {...(flatPatternCutLengthMm !== undefined ? { flatPatternCutLengthMm } : {})}
              {...(flatPatternBendCount !== undefined ? { flatPatternBendCount } : {})}
              {...(flatPatternHoleCount !== undefined ? { flatPatternHoleCount } : {})}
              {...(flatPatternPierceCount !== undefined ? { flatPatternPierceCount } : {})}
              {...(flatPatternBlanks !== undefined ? { flatPatternBlanks } : {})}
              {...(flatPatternAreaMm2 !== undefined ? { flatPatternAreaMm2 } : {})}
            />
          </ErrorBoundary>
        </Suspense>

        {/* The part's picture, until the model itself is drawn */}
        {posterUrl && !error && <ModelPoster url={posterUrl} name={viewerName} gone={modelSettled} />}

        {/* Error Overlay */}
        {error && (
          <div className="absolute inset-0 bg-background/95 backdrop-blur-xs flex items-center justify-center p-6 z-50">
            <div className="text-center max-w-md">
              <div className="h-16 w-16 mx-auto mb-4 rounded-full bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="h-8 w-8 text-warning" />
              </div>
              <h3 className="text-lg font-semibold mb-2">Failed to load 3D model</h3>
              <p className="text-sm text-muted-foreground mb-4">{error}</p>
              <div className="flex gap-2 justify-center">
                <Button variant="outline" onClick={handleRetry}>
                  <RotateCcw className="h-4 w-4 mr-2" />
                  Retry
                </Button>
                <Button asChild>
                  <OriginalDownloadLink fileUrl={fileUrl} bomItemId={bomItemId}>
                    <Download className="h-4 w-4 mr-2" />
                    Download File
                  </OriginalDownloadLink>
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Unsupported Format Fallback
  return (
    <div className="relative h-full min-h-[400px] border rounded-lg overflow-hidden bg-muted/20 flex items-center justify-center p-8">
      <div className="text-center max-w-md">
        <div className="h-16 w-16 mx-auto mb-4 rounded-full bg-muted flex items-center justify-center">
          <FileText className="h-8 w-8" />
        </div>
        <h3 className="text-lg font-semibold mb-2">Unsupported File Format</h3>
        <p className="text-sm text-muted-foreground mb-4">
          File type "{fileType}" cannot be previewed in browser
        </p>
        <Button asChild>
          <OriginalDownloadLink fileUrl={fileUrl} bomItemId={bomItemId}>
            <Download className="h-4 w-4 mr-2" />
            Download File
          </OriginalDownloadLink>
        </Button>
      </div>
    </div>
  );
}
