"""
CAD Engine - STEP to STL Conversion Service

Professional implementation using OpenCascade (pythonocc-core)
Refactored with clean code principles, SOLID design, and security best practices

Author: mithran Platform
Standards: ISO 10303 (STEP), STL Binary Format
"""

import json
import os
import logging
import tempfile
import hashlib
import re
import hmac
import importlib.metadata
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple
from contextlib import asynccontextmanager, contextmanager

from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, File, UploadFile, HTTPException, BackgroundTasks, Request, Security, Form, Depends
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, StrictInt
from fastapi.responses import FileResponse, JSONResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security.api_key import APIKeyHeader
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded
import uvicorn

from shared.config import AppConfig
from shared.services import StepReader, ShapeMesher, StlWriter, ConversionService
from shared.validators import CONVERTIBLE_EXTENSIONS, FileValidator
from shared.analysis_gate import AnalysisGate
from shared.assembly_report import build_report, export_parts
from shared.assembly_clash import TreeError, interference_report, tree_interference_report
from shared.analysis_progress import AnalysisProgress
from shared.kept_results import KeptResults, analysis_key
from shared.part_analysis import ComponentFeatureCache, analyze_part
from shared.memory_optimizer import AdvancedCADMemoryOptimizer
from shared.exceptions import (
    CADEngineException,
    FileValidationError,
    ConversionError,
    StepReadError,
    UnknownPartError,
)
from shared import telemetry
from shared.error_reporting import report_failure
from shared import sldprt_converter
from parasolid.convert import PARASOLID_EXTENSIONS, ParasolidRefused, ParasolidUnavailable, convert_to_step, looks_like_parasolid
from mesh.convert import MESH_EXTENSIONS, UNITS as MESH_UNITS, MeshRefused, convert_to_step as convert_mesh_to_step
from mesh.triangles import looks_like_stl
from drawing3d.api import router as drawing_sheet_router
from shared.drawing_analyzer import router as drawing_router
from drawing3d.build_api import router as drawing_build_router
from pcb.extraction.board import ExtractionError, extract_board
from pcb.extraction.render import render_board
from pcb.service import Refusal, board_capabilities, parse_manifest, read_board_files, refused

# ============================================================================
# CONFIGURATION & LOGGING
# ============================================================================

# Load configuration from environment
config = AppConfig.from_env()
config.validate()

# Configure logging
logging.basicConfig(
    level=getattr(logging, config.log_level),
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)

# Errors only are kept, in a daily file deleted after 15 days -- never in a
# database. ERROR_LOG_DIR (default "logs"); ERROR_LOG_FILE=false turns it off.
if os.getenv("ERROR_LOG_FILE", "true").lower() != "false":
    import logging.handlers
    _error_log_dir = os.getenv("ERROR_LOG_DIR", "logs")
    try:
        os.makedirs(_error_log_dir, exist_ok=True)
        _error_file = logging.handlers.TimedRotatingFileHandler(
            os.path.join(_error_log_dir, "error.log"), when="midnight", backupCount=15, encoding="utf-8",
        )
        _error_file.setLevel(logging.ERROR)
        _error_file.setFormatter(logging.Formatter('%(asctime)s - %(name)s - %(levelname)s - %(message)s'))
        logging.getLogger().addHandler(_error_file)
    except OSError as _e:
        logging.getLogger(__name__).warning(f"error log file disabled: {_e}")
logger = logging.getLogger(__name__)

# Log startup configuration (sanitized)
logger.info(f"Starting CAD Engine in {config.environment} mode")
logger.info(f"Port: {config.port}")
logger.info(f"Max file size: {config.max_file_size_bytes / (1024 * 1024):.2f}MB")
logger.info(f"Rate limit: {config.rate_limit_per_minute} requests/minute")
logger.info(f"CORS origins: {config.cors_origins}")

# ============================================================================
# RATE LIMITING
# ============================================================================

# Initialize rate limiter
limiter = Limiter(key_func=get_remote_address)

# ============================================================================
# APPLICATION LIFECYCLE
# ============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager - handles startup and shutdown"""
    
    # Startup
    logger.info("Initializing CAD Engine services...")

    # Create temp directory if it doesn't exist
    os.makedirs(config.temp_dir, exist_ok=True)
    logger.info(f"Temp directory: {config.temp_dir}")

    app.state.component_cache = ComponentFeatureCache(Path(config.temp_dir) / "cf_disk_cache")
    # A finished analysis is kept under what it was made from (kept_results.analysis_key), so the same model asked the same way is answered
    # from the file. What each step of an analysis took is kept beside it: the next one's progress is measured against it.
    app.state.analysis_results = KeptResults(
        Path(config.temp_dir) / "analysis_results", ttl_seconds=config.kept_analysis_days * 24 * 3600, max_files=config.kept_analyses,
    )
    # A part's generated NC programs are kept the same way: planning them takes minutes on a large part, and a caller that stopped waiting
    # asks again for the same programs. A large part's are about 10 MB of G-code, and the backend stores them with the part once it has
    # them, so only the newest few are kept here.
    app.state.cam_results = KeptResults(
        Path(config.temp_dir) / "cam_results", ttl_seconds=config.kept_analysis_days * 24 * 3600, max_files=KEPT_CAM_RESULTS,
    )
    app.state.analysis_progress = AnalysisProgress(
        KeptResults(Path(config.temp_dir) / "analysis_steps", ttl_seconds=365 * 24 * 3600, max_files=200, in_memory=50),
    )
    analysis_gate.start_watchdog()

    # Initialize services with dependency injection
    step_reader = StepReader()
    shape_mesher = ShapeMesher(
        linear_deflection=config.linear_deflection,
        angular_deflection=config.angular_deflection
    )
    stl_writer = StlWriter(ascii_mode=False)  # Binary STL for smaller files
    
    # Create conversion service
    conversion_service = ConversionService(
        step_reader=step_reader,
        shape_mesher=shape_mesher,
        stl_writer=stl_writer
    )
    
    # Create file validator
    file_validator = FileValidator(
        max_file_size_bytes=config.max_file_size_bytes
    )
    
    # Create advanced memory optimizer
    memory_optimizer = AdvancedCADMemoryOptimizer(
        cache_dir=config.temp_dir,
        max_memory_mb=2048
    )
    
    # Store in app state
    app.state.conversion_service = conversion_service
    app.state.file_validator = file_validator
    app.state.memory_optimizer = memory_optimizer
    app.state.config = config
    
    logger.info("CAD Engine services initialized successfully")
    
    yield
    
    # Shutdown
    logger.info("Shutting down CAD Engine...")
    telemetry.shutdown()  # bounded flush; a no-op when telemetry is off

# ============================================================================
# FASTAPI APPLICATION
# ============================================================================

app = FastAPI(
    title="mithran CAD Engine",
    description="Professional STEP to STL conversion service with security and rate limiting",
    version="2.0.0",
    lifespan=lifespan
)

# Add rate limiter to app state
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# ============================================================================
# API KEY AUTHENTICATION
# ============================================================================

_CAD_API_KEY = os.getenv("CAD_ENGINE_API_KEY", "")
_api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

async def require_api_key(api_key: str = Security(_api_key_header)):
    # Fail closed in every environment: an unset key refuses every protected route instead of opening
    # them. Local runs set CAD_ENGINE_API_KEY like any other deployment (docker-compose.yml requires it).
    if not _CAD_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Service misconfigured: CAD_ENGINE_API_KEY is not set",
        )
    if not api_key or not hmac.compare_digest(api_key, _CAD_API_KEY):
        raise HTTPException(status_code=403, detail="Invalid or missing API key")

def _internal_error(operation: str, status_code: int = 500) -> HTTPException:
    """An error response for the exception being handled: the traceback goes to the log under a fresh error id, the caller gets
    only the id. Exception text can carry file paths, library internals or customer content, so it never goes into the response."""
    return HTTPException(status_code=status_code, detail=report_failure(operation, logger))


# 2D Drawing analysis (text read from the PDF with PDFium; no AI)
app.include_router(drawing_router, prefix="/drawing", tags=["drawing"], dependencies=[Security(require_api_key)])
app.include_router(drawing_sheet_router, prefix="/drawing", tags=["drawing"], dependencies=[Security(require_api_key)])
app.include_router(drawing_build_router, prefix="/drawing", tags=["drawing"], dependencies=[Security(require_api_key)])

# ============================================================================
# MIDDLEWARE
# ============================================================================

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    max_age=3600,  # Cache preflight requests for 1 hour
)

# Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set (see shared/telemetry.py). Continues an inbound traceparent from the backend.
telemetry.setup(app, service_name="mithran-cad-engine", environment=config.environment)

# ============================================================================
# UTILITY FUNCTIONS
# ============================================================================

def cleanup_files(*file_paths):
    """
    Background task to cleanup temporary files after response is sent
    """
    for file_path in file_paths:
        try:
            if file_path and os.path.exists(file_path):
                os.unlink(file_path)
                logger.info(f"Cleaned up temp file: {file_path}")
        except Exception as e:
            logger.warning(f"Cleanup error for {file_path}: {str(e)}")


def read_checked_upload(file: UploadFile, file_validator: FileValidator, allowed: Optional[set] = None) -> tuple:
    """The upload's allowed extension and content, refused with 400 before any temp file exists (wrong extension, too large).
    The temp file is then named with the checked extension, never the client's own suffix. `allowed` is given by the one route
    that reads more than the analysis routes do (the conversion: IGES too)."""
    try:
        if allowed is not None:
            return file_validator.read_upload(file.file, file.filename, allowed)
        return file_validator.read_upload(file.file, file.filename)
    except FileValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))

# ============================================================================
# HEALTH & STATUS ENDPOINTS
# ============================================================================

@app.get("/")
async def root() -> Dict[str, Any]:
    """Root endpoint - service information"""
    return {
        "service": "mithran CAD Engine",
        "status": "running",
        "version": "2.0.0",
        "engine": "OpenCascade Technology (OCCT)",
        "environment": config.environment
    }


# Heavy OCC work runs in the threadpool (the handlers are plain `def`); the gate bounds how many run at once and
# restarts the process if one hangs (see shared/analysis_gate.py).
analysis_gate = AnalysisGate(config.max_concurrent_analyses, config.queue_wait_seconds, config.analysis_hard_limit_seconds)
analysis_slot = analysis_gate.slot
# The same slot for a handler that takes it part way through, not for its whole request.
holding_analysis_slot = contextmanager(analysis_gate.slot)
MAX_ASSEMBLY_FILES = 500
KEPT_CAM_RESULTS = 30



@app.get("/ready")
async def ready() -> JSONResponse:
    """Readiness: can this instance take work? 200, or 503 with reason codes only (the response is unauthenticated).

    /health stays a plain capability report. Backend readiness probes this route, so an instance with no API key
    (which refuses every protected route), or with an unwritable temp directory, is reported before it fails a real upload.
    """
    problems = []
    if not _CAD_API_KEY:
        problems.append("api_key_not_configured")
    if not (os.path.isdir(config.temp_dir) and os.access(config.temp_dir, os.W_OK)):
        problems.append("temp_dir_not_writable")
    return JSONResponse(status_code=503 if problems else 200, content={"ready": not problems, "problems": problems})


def _package_version(package: str) -> str:
    try:
        return importlib.metadata.version(package)
    except importlib.metadata.PackageNotFoundError:
        return "unknown"


@app.get("/health")
async def health() -> Dict[str, Any]:
    """Detailed health check endpoint with advanced capabilities"""
    return {
        "status": "healthy",
        "opencascade": "pythonocc-core 7.7.2",
        "capabilities": [
            "STEP/IGES to STL Conversion",
            "Advanced Geometry Analysis", 
            "DFM Analysis with AI Insights",
            "Memory Optimization (50-80% reduction)",
            "Real-time Manufacturing Recommendations",
            "Intelligent Caching and LOD Generation"
        ],
        "limits": {
            "max_file_size_mb": config.max_file_size_bytes / (1024 * 1024),
            "rate_limit_per_minute": config.rate_limit_per_minute,
            "max_memory_mb": 2048,
            "max_concurrent_analyses": analysis_gate.max_concurrent,
            "analysis_hard_limit_seconds": config.analysis_hard_limit_seconds
        },
        "load": {
            "analyses_running": analysis_gate.running(),
            "oldest_analysis_seconds": round(analysis_gate.oldest_seconds(), 1)
        },
        "conversion_settings": {
            "linear_deflection": config.linear_deflection,
            "angular_deflection": config.angular_deflection
        },
        "advanced_features": {
            "memory_optimizer_version": "2.1.0",
            "dfm_standards": ["ISO 2768", "ASME Y14.5"],
            "optimization_strategies": ["aggressive", "balanced", "conservative"],
            "supported_processes": ["CNC Machining", "Investment Casting", "Sheet Metal", "Additive Manufacturing"]
        },
        "board": {
            **board_capabilities(),
            "max_files": config.max_board_files,
            "libraries": {"gerbonara": _package_version("gerbonara"), "openpyxl": _package_version("openpyxl")},
        },
        # Parasolid transmit files are converted to STEP (POST /convert/parasolid-to-step); "unknown" where this build has no parser.
        "parasolid": {"extensions": sorted(PARASOLID_EXTENSIONS), "parser": _package_version("parasolid-kit")},
        # STL meshes are rebuilt as solids and converted to STEP (POST /convert/mesh-to-step); an STL file has no unit, the caller names it.
        "mesh": {"extensions": sorted(MESH_EXTENSIONS), "units": sorted(MESH_UNITS)},
        "performance_targets": {
            "analysis_time_large_files": "< 10 seconds",
            "memory_reduction": "50-80%",
            "accuracy": "95%+",
            "cache_hit_rate": "> 85%"
        }
    }

# ============================================================================
# CONVERSION ENDPOINTS
# ============================================================================

@app.post("/convert/step-to-stl")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def convert_step_to_stl(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> FileResponse:
    """
    Convert a STEP or IGES file to the STL mesh a browser shows, with security validation

    A plain `def` holding an analysis slot, like every heavy OpenCascade route: reading and meshing a model takes seconds
    of CPU and hundreds of megabytes, so it runs in the threadpool (the event loop, and with it /health, stays free) and
    counts against MAX_CONCURRENT_ANALYSES.
    
    Security features:
    - File size validation
    - File type validation (extension + magic number)
    - Rate limiting
    - Automatic cleanup
    
    Args:
        request: FastAPI request (for rate limiting)
        background_tasks: Background task manager
        file: Uploaded STEP/IGES file
        
    Returns:
        STL file (binary format)
        
    Raises:
        HTTPException: On validation or conversion errors
    """
    conversion_service: ConversionService = request.app.state.conversion_service
    file_validator: FileValidator = request.app.state.file_validator
    
    logger.info(f"Received conversion request: {file.filename} from {get_remote_address(request)}")
    
    step_path = None
    stl_path = None
    file_ext, content = read_checked_upload(file, file_validator, CONVERTIBLE_EXTENSIONS)

    try:
        # Create temporary file for uploaded content
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
            step_path = temp_step.name

            # Write uploaded file to temp location
            temp_step.write(content)  # type: ignore
            temp_step.flush()
        
        # Validate file (size, extension, magic number)
        try:
            validated_ext, file_size = file_validator.validate_file(step_path, file.filename, CONVERTIBLE_EXTENSIONS)
            logger.info(f"File validated: {file.filename} ({file_size} bytes)")
        except FileValidationError as e:
            cleanup_files(step_path)
            logger.warning(f"File validation failed: {str(e)}")
            raise HTTPException(status_code=400, detail=str(e))
        
        # SolidWorks files need FreeCAD conversion to STEP before OpenCascade can read them
        if file_ext == '.sldprt':
            try:
                converted = sldprt_converter.convert(step_path, config.temp_dir)
                cleanup_files(step_path)
                step_path = converted
            except RuntimeError as e:
                cleanup_files(step_path)
                raise HTTPException(status_code=422, detail=str(e))

        # Create output STL path
        stl_path = str(Path(step_path).with_suffix('.stl'))

        # Convert STEP to STL
        try:
            output_path, stl_tri_count = conversion_service.convert(step_path, stl_path)
            logger.info(f"Conversion successful: {file.filename} → STL ({stl_tri_count} triangles)")
        except ConversionError:
            cleanup_files(step_path, stl_path)
            raise _internal_error("Conversion", status_code=422)

        # Schedule cleanup after response is sent
        background_tasks.add_task(cleanup_files, step_path, stl_path)

        # Return STL file — X-STL-Triangle-Count header used for face_map ordering verification:
        # compare this value to face_map_tri_total logged by /analyze/geometry.
        return FileResponse(
            output_path,
            media_type="application/octet-stream",
            filename=Path(file.filename).stem + ".stl",
            headers={
                "X-Original-Filename": file.filename,
                "X-Conversion-Engine": "OpenCascade",
                "X-File-Size": str(os.path.getsize(output_path)),
                "X-Mesh-Quality": f"linear={config.linear_deflection},angular={config.angular_deflection}",
                "X-STL-Triangle-Count": str(stl_tri_count),
            }
        )
    
    except HTTPException:
        raise
    except Exception as e:
        # Cleanup on unexpected error
        cleanup_files(step_path, stl_path)
        logger.error(f"Unexpected error: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="Internal server error during conversion"
        )


def parasolid_refusal(refused: ParasolidRefused) -> HTTPException:
    """The 422 for a Parasolid file that is not converted: the refusal's own code and sentence."""
    return HTTPException(status_code=422, detail={"code": refused.code, "message": refused.message})


@app.post("/convert/parasolid-to-step")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def convert_parasolid_to_step(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> FileResponse:
    """
    Convert a Parasolid transmit file (.x_t text, .x_b binary) to the STEP file every other route reads.

    The kernel has no Parasolid reader: the file is parsed and each solid body is built from the source's own surfaces, curves
    and topology (parasolid/convert.py). The STEP is returned only when the built solid passes every check there and reads back
    as the same solid; otherwise 422 with the reason and its code, as a part is costed from what its model measures and a wrong
    solid is worse than none. The report of what was built goes in the X-Conversion-Report header (JSON).

    A plain `def` holding an analysis slot, like every heavy OpenCascade route.
    """
    file_validator: FileValidator = request.app.state.file_validator
    file_ext, content = read_checked_upload(file, file_validator, PARASOLID_EXTENSIONS)
    if not looks_like_parasolid(content[:512]):
        raise HTTPException(status_code=400, detail="File content does not match the Parasolid transmit format. Please upload a valid .x_t or .x_b file.")

    logger.info(f"Received Parasolid conversion request: {file.filename} from {get_remote_address(request)}")
    source_path = None
    step_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_source:
            source_path = temp_source.name
            temp_source.write(content)
        step_path = str(Path(source_path).with_suffix(".step"))
        stem = Path(file.filename or "part").stem
        try:
            made = convert_to_step(source_path, step_path, stem)
        except ParasolidRefused as refused:
            # The engine's own refusal: its code and its sentence were written for the caller (parasolid/convert.py), no library's text.
            cleanup_files(source_path, step_path)
            logger.warning(f"Parasolid conversion refused ({refused.code}): {refused.message}")
            raise parasolid_refusal(refused)
        except ParasolidUnavailable:
            cleanup_files(source_path, step_path)
            raise HTTPException(status_code=501, detail={"code": "no_reader", "message": "This build of the CAD engine has no Parasolid reader."})

        logger.info(f"Parasolid conversion successful: {file.filename} → STEP ({made.report.get('faces')} faces, {made.report.get('seconds')} s)")
        background_tasks.add_task(cleanup_files, source_path, step_path)
        return FileResponse(
            step_path,
            media_type="model/step",
            filename=stem + ".step",
            headers={"X-Conversion-Report": json.dumps(made.report, separators=(",", ":"))},
        )
    except HTTPException:
        raise
    except Exception as e:
        cleanup_files(source_path, step_path)
        logger.error(f"Unexpected error in Parasolid conversion: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error during conversion")


def mesh_refusal(refused: MeshRefused) -> HTTPException:
    """The 422 for an STL mesh that is not converted: the refusal's own code and sentence."""
    return HTTPException(status_code=422, detail={"code": refused.code, "message": refused.message})


@app.post("/convert/mesh-to-step")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def convert_mesh_to_step_route(
    request: Request,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    unit: str = Form("mm"),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> FileResponse:
    """
    Convert an STL mesh to the STEP file every other route reads.

    An STL file is triangles only. The faces of the part they were cut from (planes, cylinders, cones, spheres, tori) are found
    again and the solid is built from them (mesh/convert.py), so the part family, the features and the costs that follow are
    worked out from an STL part exactly as from a STEP part. The STEP is returned only when the built solid passes every check
    there and reads back as the same solid; otherwise 422 with the reason and its code (an open mesh, a free-form or scanned
    skin, faces that do not close into a solid). The report of what was built goes in the X-Conversion-Report header (JSON).

    `unit` is what one of the file's numbers is (mm, cm, m, in, ft): an STL file does not say. Millimetres when not given.

    A plain `def` holding an analysis slot, like every heavy OpenCascade route.
    """
    file_validator: FileValidator = request.app.state.file_validator
    file_ext, content = read_checked_upload(file, file_validator, MESH_EXTENSIONS)
    if unit not in MESH_UNITS:
        raise HTTPException(status_code=422, detail={"code": "unknown_unit", "message": f"unit must be one of {', '.join(sorted(MESH_UNITS))}"})
    if not looks_like_stl(content):
        raise HTTPException(status_code=400, detail="File content does not match the STL format. Please upload a valid .stl file.")

    logger.info(f"Received mesh conversion request: {file.filename} from {get_remote_address(request)}")
    source_path = None
    step_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_source:
            source_path = temp_source.name
            temp_source.write(content)
        step_path = str(Path(source_path).with_suffix(".step"))
        stem = Path(file.filename or "part").stem
        try:
            made = convert_mesh_to_step(source_path, step_path, stem, unit)
        except MeshRefused as refused:
            # The engine's own refusal: its code and its sentence were written for the caller (mesh/convert.py), no library's text.
            cleanup_files(source_path, step_path)
            logger.warning(f"Mesh conversion refused ({refused.code}): {refused.message}")
            raise mesh_refusal(refused)

        logger.info(f"Mesh conversion successful: {file.filename} → STEP ({made.report.get('faces')} faces from {made.report.get('triangles')} triangles, {made.report.get('seconds')} s)")
        background_tasks.add_task(cleanup_files, source_path, step_path)
        return FileResponse(
            step_path,
            media_type="model/step",
            filename=stem + ".step",
            headers={"X-Conversion-Report": json.dumps(made.report, separators=(",", ":"))},
        )
    except HTTPException:
        raise
    except Exception as e:
        cleanup_files(source_path, step_path)
        logger.error(f"Unexpected error in mesh conversion: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error during conversion")


@app.post("/convert/step-to-stl-base64")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def convert_step_to_stl_base64(
    request: Request,
    file: UploadFile = File(...),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    Convert STEP file to STL and return as base64
    
    Useful for direct embedding in responses or APIs
    
    Args:
        request: FastAPI request (for rate limiting)
        file: Uploaded STEP/IGES file
        
    Returns:
        JSON with base64-encoded STL data
        
    Raises:
        HTTPException: On validation or conversion errors
    """
    import base64
    
    conversion_service: ConversionService = request.app.state.conversion_service
    file_validator: FileValidator = request.app.state.file_validator
    
    logger.info(f"Received base64 conversion request: {file.filename}")
    
    step_path = None
    stl_path = None
    file_ext, content = read_checked_upload(file, file_validator)

    try:
        # Create temporary file
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
            step_path = temp_step.name
            temp_step.write(content)  # type: ignore
            temp_step.flush()
        
        # Validate file
        try:
            validated_ext, file_size = file_validator.validate_file(step_path, file.filename)
        except FileValidationError as e:
            cleanup_files(step_path)
            raise HTTPException(status_code=400, detail=str(e))

        # SolidWorks files need FreeCAD conversion to STEP before OpenCascade can read them
        if file_ext == '.sldprt':
            try:
                converted = sldprt_converter.convert(step_path, config.temp_dir)
                cleanup_files(step_path)
                step_path = converted
            except RuntimeError as e:
                cleanup_files(step_path)
                raise HTTPException(status_code=422, detail=str(e))

        stl_path = str(Path(step_path).with_suffix('.stl'))

        # Convert
        try:
            output_path, stl_tri_count = conversion_service.convert(step_path, stl_path)
        except ConversionError:
            cleanup_files(step_path, stl_path)
            raise _internal_error("Conversion", status_code=422)

        # Read STL and encode to base64
        with open(output_path, 'rb') as f:
            stl_data = f.read()

        stl_base64 = base64.b64encode(stl_data).decode('utf-8')

        return {
            "success": True,
            "original_filename": file.filename,
            "stl_filename": Path(file.filename).stem + ".stl",
            "stl_size": len(stl_data),
            "stl_base64": stl_base64,
            "stl_tri_count": stl_tri_count,
            "mesh_quality": {
                "linear_deflection": config.linear_deflection,
                "angular_deflection": config.angular_deflection
            }
        }
    
    finally:
        # Always cleanup
        cleanup_files(step_path, stl_path)


# ============================================================================
# ADVANCED MEMORY OPTIMIZATION ENDPOINTS
# ============================================================================

@app.post("/analyze/geometry")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def analyze_geometry_advanced(
    request: Request,
    file: UploadFile = File(...),
    strategy: str = Form("balanced"),
    force_reanalysis: bool = Form(False),
    user_processes: str = Form(""),
    family_hint: str = Form(""),
    pull_direction: str = Form(""),
    run_id: str = Form(""),
    _auth: None = Security(require_api_key),
) -> JSONResponse:
    """
    Advanced geometry analysis with DFM insights and memory optimization.

    The same model asked the same way (family_hint, pull_direction, strategy, user_processes) by the same engine code is analysed once: the
    answer is kept and given again (shared/kept_results.py). `force_reanalysis` works it again and keeps the new answer.

    With a `run_id` (letters, digits and dashes, the caller's own) the analysis can be followed while it runs: GET /analyze/progress/{run_id}.

    Accepts optional `user_processes` as a JSON string — array of process objects
    from the calling application's process database. When provided, the AI DFM
    analysis will evaluate each process against the actual part geometry and rank
    them by suitability. Format: [{"processName":"CNC Milling","processCategory":"Machining",
    "machineType":"VMC","cycleTimeMinutes":45,"setupTimeMinutes":30}, ...]

    Accepts optional `family_hint` -- an explicit manual override (the
    Create BOM Item process dropdown). Pass one of shared.part_family's real
    platform families ("sheet_metal", "milled", "turned", "mill_turn",
    "plastic_molded", "die_cast") to force that family's extractor instead of
    the real geometric classifier chain -- this is the only way to reach
    "die_cast" today, since no automatic die-cast classifier exists yet
    (routing-adjacent inference, deliberately deferred). "machined" (the
    part's Process is a machining process) and "two_model" are not families:
    the part is analysed as a machined part and the geometry picks milled,
    turned or mill-turn. Any other value (including the default "") is
    ignored and the real classifier chain runs unchanged.
    """
    import json as _json

    memory_optimizer: AdvancedCADMemoryOptimizer = request.app.state.memory_optimizer
    file_validator: FileValidator = request.app.state.file_validator

    logger.info(f"Received advanced analysis request: {file.filename} with strategy: {strategy}")

    pull_axis_vector = _pull_axis_vector(pull_direction)  # refused before any file work when it is not x, y or z

    # Parse user_processes JSON if provided
    parsed_processes = []
    if user_processes:
        try:
            parsed_processes = _json.loads(user_processes)
            logger.info(f"Received {len(parsed_processes)} user processes for AI matching")
        except Exception as e:
            logger.warning(f"Failed to parse user_processes JSON: {e}")

    step_path = None
    file_ext, content = read_checked_upload(file, file_validator)
    file_hash = hashlib.sha256(content).hexdigest()

    results: KeptResults = request.app.state.analysis_results
    result_key = analysis_key(
        file_hash, filename=file.filename, family_hint=family_hint, pull_direction=pull_axis_vector, strategy=strategy,
        user_processes=parsed_processes, face_graph_max_faces=config.face_graph_max_faces,
    )
    if not force_reanalysis:
        kept = results.get(result_key)
        if kept is not None:
            logger.info(f"Analysis of {file.filename} answered from the kept result {result_key[:12]}")
            return JSONResponse(content=kept)

    # One analysis of a model at a time: the same question asked again while it is worked (by a caller that stopped waiting) waits for that
    # answer and is given it, instead of working the model a second time beside the first.
    with results.once(result_key) as waited:
        kept = results.get(result_key) if waited else None
        if kept is not None:
            logger.info(f"Analysis of {file.filename} answered from the result {result_key[:12]} it waited for")
            return JSONResponse(content=kept)
        # Only an analysis holds a slot (analysis_gate): a kept answer is a read, and never waits behind another part's analysis.
        with holding_analysis_slot():
            progress: AnalysisProgress = request.app.state.analysis_progress
            followed = run_id if _RUN_ID.fullmatch(run_id) else ""
            following = progress.begin(followed, family_hint or "auto", "Reading the model", len(content)) if followed else None
            completed = False

            try:
                with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
                    step_path = temp_step.name
                    temp_step.write(content)
                    temp_step.flush()

                try:
                    validated_ext, file_size = file_validator.validate_file(step_path, file.filename)
                    logger.info(f"File validated for analysis: {file.filename} ({file_size} bytes)")
                except FileValidationError as e:
                    cleanup_files(step_path)
                    raise HTTPException(status_code=400, detail=str(e))

                # SolidWorks files need FreeCAD conversion to STEP before OpenCascade can read them
                converted_path = None
                if file_ext == '.sldprt':
                    try:
                        converted_path = sldprt_converter.convert(step_path, config.temp_dir)
                        cleanup_files(step_path)
                        step_path = converted_path
                        converted_path = None  # ownership transferred to step_path
                    except RuntimeError as e:
                        cleanup_files(step_path)
                        raise HTTPException(status_code=422, detail=str(e))

                try:
                    step_reader = StepReader()
                    with telemetry.stage("step_load", expected=(StepReadError,)):
                        shape = step_reader.read(step_path)
                    logger.info("STEP file successfully read for analysis")
                except Exception as e:
                    cleanup_files(step_path)
                    raise _internal_error("Reading the STEP file", status_code=422)

                try:
                    response = analyze_part(
                        pull_direction=pull_axis_vector,
                        shape=shape, step_path=step_path, filename=file.filename, file_hash=file_hash,
                        memory_optimizer=memory_optimizer, component_cache=request.app.state.component_cache,
                        face_graph_max_faces=config.face_graph_max_faces, strategy=strategy,
                        # Worked afresh, always: the kept result above is the one answer that is reused, and its key names the engine's code. The
                        # caches further in are keyed by hand-kept versions and must not answer for code that has changed since they were written.
                        force_reanalysis=True, user_processes=parsed_processes, family_hint=family_hint,
                    )
                    logger.info(f"Advanced analysis completed for {file.filename}")
                    # Encoded once: what is kept is exactly what is sent, now and every time it is asked for again.
                    answer = jsonable_encoder(response)
                    results.put(result_key, answer)
                    completed = True
                    return JSONResponse(content=answer)

                except Exception:
                    cleanup_files(step_path)
                    raise _internal_error("Analysis")

            finally:
                if following is not None:
                    progress.end(followed, following, completed)
                cleanup_files(step_path)


@app.get("/analyze/progress/{run_id}")
def read_analysis_progress(run_id: str, request: Request, _auth: None = Security(require_api_key)) -> Dict[str, Any]:
    """
    Where the analysis started with this run_id is: its step, the seconds it has taken, and, once an analysis of its kind has been timed
    before, the percent done and the seconds left (both null until then). 404 when no analysis is running under the id: it has not started,
    it is over, or it was answered from a kept result.
    """
    state = request.app.state.analysis_progress.read(run_id)
    if state is None:
        raise HTTPException(status_code=404, detail="No analysis is running under this id")
    return state


_RUN_ID = re.compile(r"[A-Za-z0-9-]{1,64}")


def _pull_axis_vector(axis: str) -> Optional[Tuple[float, float, float]]:
    """The mold-opening axis the engineer fixed ('x' | 'y' | 'z'), as a unit vector; None for the automatic choice. Anything else is refused, never guessed."""
    a = (axis or "").strip().lower()
    if not a:
        return None
    vectors = {"x": (1.0, 0.0, 0.0), "y": (0.0, 1.0, 0.0), "z": (0.0, 0.0, 1.0)}
    if a not in vectors:
        raise HTTPException(status_code=422, detail="pull_direction must be x, y or z")
    return vectors[a]


NEST_MAX_OUTLINE_POINTS = 20000
NEST_MAX_HOLES = 5000
NEST_MAX_ROTATIONS = 72
NEST_MAX_QUANTITY = 1_000_000


class NestHoleIn(BaseModel):
    cx_mm: float
    cy_mm: float
    diameter_mm: float


class NestRequest(BaseModel):
    # Real flat-pattern outline points from /analyze/geometry's
    # flat_pattern_outline_points_mm -- this endpoint does NOT re-parse a
    # CAD file; the caller already has the extracted geometry and is only
    # asking "how would this real shape pack onto this stock/quantity."
    # Bounded: the nesting work grows with the points, holes and rotations sent. The limits are far above a real flat pattern.
    outline_points_mm: list[list[float]] = Field(max_length=NEST_MAX_OUTLINE_POINTS)
    holes_mm: list[NestHoleIn] = Field(default=[], max_length=NEST_MAX_HOLES)
    sheet_width_mm: float
    sheet_length_mm: float
    quantity: int = Field(le=NEST_MAX_QUANTITY)
    kerf_mm: float = 0.0
    edge_margin_mm: float = 2.0
    allowed_rotations_deg: Optional[list[float]] = Field(default=None, max_length=NEST_MAX_ROTATIONS)


@app.post("/measure/geometry")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def measure_geometry(
    request: Request,
    file: UploadFile = File(...),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    The process-independent measurements of a solid only: volume (mm3),
    surface area (mm2) and the sorted bounding box (mm). No family
    classification and no feature extraction -- those need the part's process,
    which the Create BOM Item dialog asks for first. Same reader and the same
    measurement (shared/solid_measures.py) as /analyze/geometry.
    """
    from shared.solid_measures import measure_solid

    file_validator: FileValidator = request.app.state.file_validator
    step_path = None
    file_ext, content = read_checked_upload(file, file_validator)
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
            step_path = temp_step.name
            temp_step.write(content)
            temp_step.flush()
        try:
            file_validator.validate_file(step_path, file.filename)
        except FileValidationError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if file_ext == '.sldprt':
            try:
                converted = sldprt_converter.convert(step_path, config.temp_dir)
            except RuntimeError as e:
                raise HTTPException(status_code=422, detail=str(e))
            cleanup_files(step_path)
            step_path = converted
        try:
            shape = StepReader().read(step_path)
        except Exception as e:
            raise _internal_error("Reading the STEP file", status_code=422)
        m = measure_solid(shape)
        return {
            "volume_mm3": round(float(m["volume"]), 4),
            "surface_area_mm2": round(float(m["surface_area"]), 4),
            "bounding_box": m["bounding_box"],
        }
    finally:
        if step_path:
            cleanup_files(step_path)


@app.post("/simulate/fill")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def simulate_fill(
    request: Request,
    file: UploadFile = File(...),
    params: str = Form("{}"),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    Injection fill simulation of one part (injection_molding/FILL_SIMULATION.md). `params` is JSON (FillRequest): without
    `gate_mm` the answer is the fill mesh alone, to show the engineer where a gate can go; with a gate, a fill time, a melt
    temperature and the grade's Cross-WLF constants it is the mesh and the fill: fill time, pressure, melt-front velocity,
    weld lines, end-of-fill points and the issues. Coordinates are part-centred millimetres, the 3D viewer's frame.
    """
    from pydantic import ValidationError

    from injection_molding.fill_simulation import FillRequest, simulate

    if not config.fill_simulation_enabled:   # 404, not 503: the backend's circuit breaker reads a 5xx as an engine outage
        raise HTTPException(status_code=404, detail="Fill simulation is switched off on this server")
    try:
        fill_request = FillRequest.model_validate_json(params)
    except ValidationError as e:
        raise HTTPException(status_code=422, detail="; ".join(f"{'.'.join(str(p) for p in err['loc']) or 'params'}: {err['msg']}" for err in e.errors()))
    file_validator: FileValidator = request.app.state.file_validator
    file_ext, content = read_checked_upload(file, file_validator)
    paths: List[str] = []

    def load_shape():   # only run when this file has not been meshed yet
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
            paths.append(temp_step.name)
            temp_step.write(content)
        try:
            file_validator.validate_file(paths[0], file.filename)
        except FileValidationError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if file_ext == '.sldprt':
            try:
                paths.append(sldprt_converter.convert(paths[0], config.temp_dir))
            except RuntimeError as e:
                raise HTTPException(status_code=422, detail=str(e))
        try:
            return StepReader().read(paths[-1])
        except Exception:
            raise _internal_error("Reading the STEP file", status_code=422)

    try:
        return simulate(load_shape, hashlib.sha256(content).hexdigest(), fill_request)
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception:
        raise _internal_error("Fill simulation")
    finally:
        cleanup_files(*paths)


def _stage_step_uploads(request: Request, files: List[UploadFile], paths: List[str]) -> List[tuple]:
    """Writes the uploaded STEP files to temp files (their paths are appended to `paths` for cleanup) and validates them."""
    if len(files) > MAX_ASSEMBLY_FILES:
        raise HTTPException(status_code=400, detail=f"At most {MAX_ASSEMBLY_FILES} files per assembly")
    file_validator: FileValidator = request.app.state.file_validator
    named = []
    for upload in files:
        if Path(upload.filename).suffix.lower() not in (".step", ".stp"):
            raise HTTPException(status_code=400, detail=f"{upload.filename}: only STEP files are supported (export as STEP AP242)")
        _, content = read_checked_upload(upload, file_validator)
        with tempfile.NamedTemporaryFile(delete=False, suffix=".step", dir=config.temp_dir, mode="wb") as tmp:
            paths.append(tmp.name)
            tmp.write(content)
        try:
            file_validator.validate_file(tmp.name, upload.filename)
        except FileValidationError as e:
            raise HTTPException(status_code=400, detail=str(e))
        named.append((upload.filename, tmp.name))
    return named


@app.post("/analyze/near-net")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def analyze_near_net(
    request: Request,
    target: UploadFile = File(...),
    source: UploadFile = File(...),
    sensitivity: float = Form(82.0),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    Near-net machining: compares a finished part (`target`) with the blank it is machined from (`source`: the forging or casting as
    it arrives), both STEP files in one coordinate frame. Returns whether they are aligned (the part inside the blank, within the
    misalignment sensitivity, 0-100), the volume machined off, and every face of the part as left as supplied, carrying stock (with
    the allowance on it) or cut from solid metal (near_net/compare.py). Two models that are not aligned are reported, never aligned
    by guess.
    """
    from near_net.compare import compare_models  # type: ignore

    file_validator: FileValidator = request.app.state.file_validator
    paths: List[str] = []
    try:
        shapes = []
        for upload in (target, source):
            file_ext, content = read_checked_upload(upload, file_validator)
            with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
                paths.append(temp_step.name)
                temp_step.write(content)
            try:
                file_validator.validate_file(paths[-1], upload.filename)
            except FileValidationError as e:
                raise HTTPException(status_code=400, detail=f"{upload.filename}: {e}")
            if file_ext == '.sldprt':
                raise HTTPException(status_code=422, detail=f"{upload.filename}: send the STEP file of each model")
            try:
                shapes.append(StepReader().read(paths[-1]))
            except Exception:
                raise _internal_error(f"Reading {upload.filename}", status_code=422)
        try:
            return compare_models(shapes[0], shapes[1], sensitivity)
        except Exception:
            raise _internal_error("Comparing the two models")
    finally:
        cleanup_files(*paths)


class NcMachine(BaseModel):
    """A machine's dynamics for timing an NC program (cam/motion.py MachineLimits). Speeds mm/min, acceleration mm/s^2, jerk mm/s^3."""
    rapid_mm_min: float
    max_feed_mm_min: float
    accel_mm_s2: float
    jerk_mm_s3: Optional[float] = None
    junction_deviation_mm: float
    tool_change_s: float
    block_rate_per_s: Optional[float] = None
    spindle_start_s: float = 0.0
    # The table's turn to another work plane inside a program (a setup's program, cam/setup_program.py): the machine's index time.
    index_s: float = 0.0
    # The spindle's Z travel between the part and its tool-change position; 0: not timed (cam/motion.py change_travel_mm).
    change_travel_mm: float = Field(default=0.0, ge=0.0, le=20_000.0)
    # A wire EDM's time to thread its wire (cam/motion.py thread_s); 0: not timed.
    thread_s: float = Field(default=0.0, ge=0.0, le=600.0)


# The largest NC program read in one request: a long 3D finishing program runs to tens of megabytes of text.
NC_PROGRAM_MAX_BYTES = 50 * 1024 * 1024


@app.post("/cam/nc-time")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_nc_time(
    request: Request,
    program: UploadFile = File(...),
    machine: str = Form(...),
    kind: str = Form("mill"),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    spindle_limit_rpm: Optional[float] = Form(None),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    An NC program's machining time on one machine (cam/nc_time.py): in total, by operation and by tool, with the CAM system's own
    estimate (length over programmed feed) beside it, what was assumed and what could not be read. `machine` is the machine's dynamics
    as JSON (NcMachine); `kind` is mill or lathe. A program with a part the model does not read is timed as far as it goes and says so
    (`complete` false), never guessed. `spindle_limit_rpm` is the machine's top spindle speed: a
    program written for a faster spindle is timed at it, its feeds slowed in proportion (gcode.parse).
    """
    from cam.motion import MachineLimits  # type: ignore
    from cam.nc_time import nc_program_time  # type: ignore

    if kind not in ("mill", "lathe", "wire"):
        raise HTTPException(status_code=422, detail="kind must be mill, lathe or wire")
    try:
        limits = MachineLimits(**NcMachine.model_validate_json(machine).model_dump())
    except Exception:
        raise HTTPException(status_code=422, detail="machine: the machine's dynamics as JSON (rapid_mm_min, max_feed_mm_min, accel_mm_s2, junction_deviation_mm, tool_change_s)")
    if spindle_limit_rpm is not None and not (0 < spindle_limit_rpm <= 200_000):
        raise HTTPException(status_code=422, detail="spindle_limit_rpm: the machine's top spindle speed, above 0 and at most 200000 rpm")
    if min(limits.rapid_mm_min, limits.max_feed_mm_min, limits.accel_mm_s2) <= 0 or limits.junction_deviation_mm < 0 or limits.tool_change_s < 0:
        raise HTTPException(status_code=422, detail="machine: speeds and acceleration must be positive")
    content = await program.read(NC_PROGRAM_MAX_BYTES + 1)
    if len(content) > NC_PROGRAM_MAX_BYTES:
        raise HTTPException(status_code=413, detail=f"the NC program is larger than {NC_PROGRAM_MAX_BYTES // (1024 * 1024)} MB")
    if b"\x00" in content[:65536]:
        raise HTTPException(status_code=422, detail="the file is not a text NC program")
    text = content.decode("utf-8", errors="replace")
    try:
        return await run_in_threadpool(nc_program_time, text, limits, kind, peck_clearance_mm, tapping_reverse_s, spindle_limit_rpm)
    except Exception:
        raise _internal_error("Timing the NC program")


class NcMachineAt(BaseModel):
    """A machine to time programs on (POST /cam/nc-times): the caller's key for it, its dynamics and its top spindle speed."""
    key: str
    limits: NcMachine
    spindle_limit_rpm: Optional[float] = None


# A part's programs on the machines its routes are priced on, in one call: the engine allows the backend a few calls a minute.
NC_TIMES_MAX_PROGRAMS = 24
NC_TIMES_MAX_MACHINES = 16
NC_TIMES_MAX_BYTES = 4 * NC_PROGRAM_MAX_BYTES


@app.post("/cam/nc-times")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_nc_times(
    request: Request,
    programs: List[UploadFile] = File(...),
    machines: str = Form(...),
    kind: str = Form("mill"),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    Several NC programs, each timed on several machines, in one call (cam/nc_time.py nc_program_times): `machines` is a JSON list of
    {key, limits (NcMachine), spindle_limit_rpm}. The answer lists the programs in the order sent, each with its time on every machine
    by key, as /cam/nc-time answers for one.
    """
    from cam.motion import MachineLimits  # type: ignore
    from cam.nc_time import nc_program_times  # type: ignore

    if kind not in ("mill", "lathe", "wire"):
        raise HTTPException(status_code=422, detail="kind must be mill, lathe or wire")
    if not 1 <= len(programs) <= NC_TIMES_MAX_PROGRAMS:
        raise HTTPException(status_code=422, detail=f"programs: 1 to {NC_TIMES_MAX_PROGRAMS} NC programs")
    try:
        import json as _json
        raw = _json.loads(machines)
        if not isinstance(raw, list):
            raise ValueError("not a list")
        at = [NcMachineAt.model_validate(m) for m in raw]
    except Exception:
        raise HTTPException(status_code=422, detail="machines: a JSON list of {key, limits, spindle_limit_rpm}")
    if not 1 <= len(at) <= NC_TIMES_MAX_MACHINES or len({m.key for m in at}) != len(at):
        raise HTTPException(status_code=422, detail=f"machines: 1 to {NC_TIMES_MAX_MACHINES}, each with its own key")
    timed_on = []
    for m in at:
        limits = MachineLimits(**m.limits.model_dump())
        if min(limits.rapid_mm_min, limits.max_feed_mm_min, limits.accel_mm_s2) <= 0 or limits.junction_deviation_mm < 0 or limits.tool_change_s < 0:
            raise HTTPException(status_code=422, detail=f"machines[{m.key}]: speeds and acceleration must be positive")
        if m.spindle_limit_rpm is not None and not (0 < m.spindle_limit_rpm <= 200_000):
            raise HTTPException(status_code=422, detail=f"machines[{m.key}]: spindle_limit_rpm above 0 and at most 200000 rpm")
        timed_on.append((m.key, limits, m.spindle_limit_rpm))
    texts = []
    total = 0
    for upload in programs:
        content = await upload.read(NC_PROGRAM_MAX_BYTES + 1)
        total += len(content)
        if len(content) > NC_PROGRAM_MAX_BYTES or total > NC_TIMES_MAX_BYTES:
            raise HTTPException(status_code=413, detail=f"the NC programs are larger than this call takes ({NC_PROGRAM_MAX_BYTES // (1024 * 1024)} MB each, {NC_TIMES_MAX_BYTES // (1024 * 1024)} MB in all)")
        if b"\x00" in content[:65536]:
            raise HTTPException(status_code=422, detail=f"{upload.filename}: the file is not a text NC program")
        texts.append((upload.filename, content.decode("utf-8", errors="replace")))

    def run() -> List[Dict[str, Any]]:
        return [{"name": name, "times": nc_program_times(text, timed_on, kind, peck_clearance_mm, tapping_reverse_s)} for name, text in texts]

    try:
        return {"programs": await run_in_threadpool(run)}
    except Exception:
        raise _internal_error("Timing the NC programs")


class NcMachineSetups(NcMachineAt):
    """A machine and its setups (POST /cam/setup-times): each setup the places, from 0, of the side programs it holds."""
    setups: List[List[StrictInt]]


# A part's sides: one planned program for each side it is cut from. A part with many angled holes has dozens.
NC_SETUP_MAX_SIDES = 96


async def _side_programs(programs: List[UploadFile], stated: str) -> List[Dict[str, Any]]:
    """The planned side programs of a setup call, each with what its planner states of its operations (`stated`: a JSON list in the
    programs' order, an entry a list of {operation, faces} or null)."""
    import json as _json
    if not 1 <= len(programs) <= NC_SETUP_MAX_SIDES:
        raise HTTPException(status_code=422, detail=f"programs: 1 to {NC_SETUP_MAX_SIDES} side programs")
    try:
        said = _json.loads(stated) if stated else [None] * len(programs)
        if (not isinstance(said, list) or len(said) != len(programs)
                or any(x is not None and (not isinstance(x, list) or any(not isinstance(o, dict) for o in x)) for x in said)):
            raise ValueError("not a list of operations for each program")
    except Exception:
        raise HTTPException(status_code=422, detail="stated: a JSON list with, for each program in order, its operations or null")
    sides = []
    total = 0
    for upload, operations in zip(programs, said):
        content = await upload.read(NC_PROGRAM_MAX_BYTES + 1)
        total += len(content)
        if len(content) > NC_PROGRAM_MAX_BYTES or total > NC_TIMES_MAX_BYTES:
            raise HTTPException(status_code=413, detail=f"the NC programs are larger than this call takes ({NC_PROGRAM_MAX_BYTES // (1024 * 1024)} MB each, {NC_TIMES_MAX_BYTES // (1024 * 1024)} MB in all)")
        if b"\x00" in content[:65536]:
            raise HTTPException(status_code=422, detail=f"{upload.filename}: the file is not a text NC program")
        sides.append({"name": upload.filename, "gcode": content.decode("utf-8", errors="replace"), "operations": operations})
    return sides


def _setups_of(raw: Any, sides: int) -> List[List[int]]:
    if (not isinstance(raw, list) or not raw or any(not isinstance(s, list) or not s or any(not isinstance(i, int) or isinstance(i, bool) for i in s) for s in raw)
            or sorted(i for s in raw for i in s) != list(range(sides))):
        raise HTTPException(status_code=422, detail="setups: a list of setups, each the places (from 0) of its side programs; every side in exactly one")
    return raw


@app.post("/cam/setup-programs")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_setup_programs(
    request: Request,
    programs: List[UploadFile] = File(...),
    setups: str = Form(...),
    stated: str = Form(""),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    A machine's setup programs: one NC program for each setup, written from the part's planned side programs (cam/setup_program.py).
    `programs`: the side programs in their planned order. `setups`: a JSON list of the machine's setups in the order they are run,
    each the places (from 0) of the sides it holds. `stated`: what the planner states of each program's operations. The answer
    lists the setups in order, each with its G-code, its sides and its operations in the order they run.
    """
    from cam.setup_program import VERSION as SETUP_VERSION, assemble  # type: ignore

    sides = await _side_programs(programs, stated)
    try:
        import json as _json
        grouped = _setups_of(_json.loads(setups), len(sides))
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=422, detail="setups: a JSON list of setups")
    try:
        return {"version": SETUP_VERSION, "setups": await run_in_threadpool(lambda: assemble(sides, grouped))}
    except ValueError as err:
        raise HTTPException(status_code=422, detail=f"The side programs could not be put together: {err}")
    except Exception:
        raise _internal_error("Writing the setup programs")


@app.post("/cam/setup-toolpaths")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_setup_toolpaths(
    request: Request,
    programs: List[UploadFile] = File(...),
    setups: str = Form(...),
    machine: str = Form(...),
    stated: str = Form(""),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    The toolpaths of a machine's setup programs for the 3D viewer, one a setup in the order they are run, each as /cam/nc-toolpath
    gives one and in the model's own coordinates: a run cut on a turned side is placed by that side's frame and says the way the
    spindle stands for it. `programs`, `setups`, `stated`: as /cam/setup-programs takes them. `machine`: the machine's dynamics
    (NcMachine). The setups share NC_TOOLPATHS_MAX_POINTS points between them.
    """
    from cam.gcode import parse  # type: ignore
    from cam.generate import read_frame  # type: ignore
    from cam.motion import MachineLimits  # type: ignore
    from cam.setup_program import assemble  # type: ignore
    from cam.toolpath import toolpath  # type: ignore

    sides = await _side_programs(programs, stated)
    try:
        import json as _json
        grouped = _setups_of(_json.loads(setups), len(sides))
        limits = MachineLimits(**NcMachine.model_validate(_json.loads(machine)).model_dump())
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=422, detail="setups: a JSON list of setups; machine: the machine's dynamics (rapid_mm_min, max_feed_mm_min, accel_mm_s2, junction_deviation_mm, tool_change_s)")
    if min(limits.rapid_mm_min, limits.max_feed_mm_min, limits.accel_mm_s2) <= 0:
        raise HTTPException(status_code=422, detail="machine: speeds and acceleration must be positive")
    each = max(1000, NC_TOOLPATHS_MAX_POINTS // len(grouped))

    def run() -> List[Dict[str, Any]]:
        return [toolpath(parse(s["gcode"], "mill", peck_clearance_mm, tapping_reverse_s), limits, "mill", each, read_frame(s["gcode"]))
                for s in assemble(sides, grouped)]

    try:
        return {"toolpaths": await run_in_threadpool(run)}
    except ValueError as err:
        raise HTTPException(status_code=422, detail=f"The side programs could not be put together: {err}")
    except Exception:
        raise _internal_error("Reading the setup programs' toolpaths")


@app.post("/cam/setup-times")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_setup_times(
    request: Request,
    programs: List[UploadFile] = File(...),
    machines: str = Form(...),
    stated: str = Form(""),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    A part's planned side programs, timed as each machine runs them: in its own setups, one program a setup (cam/setup_program.py),
    in one call. `machines`: a JSON list of {key, limits (NcMachine, its index_s the table's turn), spindle_limit_rpm, setups}.
    The answer gives, for each machine by key, its setups in order: each with its name, its sides, its operations in the order
    they run (the side and the place in it each comes from) and its time as /cam/nc-time gives one program's.
    """
    from cam.motion import MachineLimits  # type: ignore
    from cam.nc_time import nc_program_time  # type: ignore
    from cam.setup_program import VERSION as SETUP_VERSION, assemble  # type: ignore

    sides = await _side_programs(programs, stated)
    try:
        import json as _json
        raw = _json.loads(machines)
        if not isinstance(raw, list):
            raise ValueError("not a list")
        at = [NcMachineSetups.model_validate(m) for m in raw]
    except Exception:
        raise HTTPException(status_code=422, detail="machines: a JSON list of {key, limits, spindle_limit_rpm, setups}")
    if not 1 <= len(at) <= NC_TIMES_MAX_MACHINES or len({m.key for m in at}) != len(at):
        raise HTTPException(status_code=422, detail=f"machines: 1 to {NC_TIMES_MAX_MACHINES}, each with its own key")
    timed_on = []
    for m in at:
        limits = MachineLimits(**m.limits.model_dump())
        if (min(limits.rapid_mm_min, limits.max_feed_mm_min, limits.accel_mm_s2) <= 0 or limits.junction_deviation_mm < 0
                or limits.tool_change_s < 0 or limits.index_s < 0):
            raise HTTPException(status_code=422, detail=f"machines[{m.key}]: speeds and acceleration must be positive")
        if m.spindle_limit_rpm is not None and not (0 < m.spindle_limit_rpm <= 200_000):
            raise HTTPException(status_code=422, detail=f"machines[{m.key}]: spindle_limit_rpm above 0 and at most 200000 rpm")
        timed_on.append((m.key, limits, m.spindle_limit_rpm, _setups_of(m.setups, len(sides))))

    def run() -> Dict[str, Any]:
        # Machines that hold the part the same way run the same programs: they are written once.
        written: Dict[str, List[Dict[str, Any]]] = {}
        out: Dict[str, Any] = {}
        for key, limits, rpm, grouped in timed_on:
            same = repr(grouped)
            if same not in written:
                written[same] = assemble(sides, grouped)
            out[key] = {"setups": [{"name": s["name"], "axis": s["axis"], "sides": s["sides"], "operations": s["operations"],
                                    "times": nc_program_time(s["gcode"], limits, "mill", peck_clearance_mm, tapping_reverse_s, rpm)}
                                   for s in written[same]]}
        return out

    try:
        return {"version": SETUP_VERSION, "machines": await run_in_threadpool(run)}
    except ValueError as err:
        raise HTTPException(status_code=422, detail=f"The side programs could not be put together: {err}")
    except Exception:
        raise _internal_error("Timing the setup programs")


# The toolpaths of several programs in one call (all of a part's setups played together): one request of the engine's per-minute
# allowance, not one a setup. Each program keeps the single route's own point budget, up to its share of this many in all
# (cam/point_shares.py: half shared equally, half by the programs' size).
NC_TOOLPATHS_MAX_POINTS = 600_000


@app.post("/cam/nc-toolpaths")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_nc_toolpaths(
    request: Request,
    programs: List[UploadFile] = File(...),
    machines: str = Form(...),
    kind: str = Form("mill"),
    max_points: int = Form(200_000),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    Several NC programs' toolpaths for the 3D viewer in one call, each as /cam/nc-toolpath gives one: `machines` is a JSON list of
    the machine dynamics (NcMachine) each program is timed on, in the programs' order. Each program is thinned to `max_points`, or
    to its share of NC_TOOLPATHS_MAX_POINTS when that is fewer: half of them shared equally, half by the programs' size, so a long
    roughing setup keeps its detail beside many short ones. The answer lists the toolpaths in the order sent.
    """
    from cam.gcode import parse, reading_kind  # type: ignore
    from cam.generate import read_frame  # type: ignore
    from cam.motion import MachineLimits  # type: ignore
    from cam.point_shares import point_shares  # type: ignore
    from cam.toolpath import toolpath  # type: ignore

    if kind not in ("mill", "lathe", "wire"):
        raise HTTPException(status_code=422, detail="kind must be mill, lathe or wire")
    if not 1 <= len(programs) <= NC_TIMES_MAX_PROGRAMS:
        raise HTTPException(status_code=422, detail=f"programs: 1 to {NC_TIMES_MAX_PROGRAMS} NC programs")
    if not 1000 <= max_points <= 1_000_000:
        raise HTTPException(status_code=422, detail="max_points must be 1000 to 1000000")
    try:
        import json as _json
        raw = _json.loads(machines)
        if not isinstance(raw, list):
            raise ValueError("not a list")
        limits = [MachineLimits(**NcMachine.model_validate(m).model_dump()) for m in raw]
    except Exception:
        raise HTTPException(status_code=422, detail="machines: a JSON list of each program's machine dynamics (rapid_mm_min, max_feed_mm_min, accel_mm_s2, junction_deviation_mm, tool_change_s)")
    if len(limits) != len(programs):
        raise HTTPException(status_code=422, detail="machines: one for each program, in the programs' order")
    if any(min(m.rapid_mm_min, m.max_feed_mm_min, m.accel_mm_s2) <= 0 for m in limits):
        raise HTTPException(status_code=422, detail="machines: speeds and acceleration must be positive")
    texts = []
    total = 0
    for upload in programs:
        content = await upload.read(NC_PROGRAM_MAX_BYTES + 1)
        total += len(content)
        if len(content) > NC_PROGRAM_MAX_BYTES or total > NC_TIMES_MAX_BYTES:
            raise HTTPException(status_code=413, detail=f"the NC programs are larger than this call takes ({NC_PROGRAM_MAX_BYTES // (1024 * 1024)} MB each, {NC_TIMES_MAX_BYTES // (1024 * 1024)} MB in all)")
        if b"\x00" in content[:65536]:
            raise HTTPException(status_code=422, detail=f"{upload.filename}: the file is not a text NC program")
        texts.append(content.decode("utf-8", errors="replace"))
    each = [max(1000, min(max_points, share)) for share in point_shares([len(text) for text in texts], NC_TOOLPATHS_MAX_POINTS)]

    def run() -> List[Dict[str, Any]]:
        return [toolpath(parse(text, kind, peck_clearance_mm, tapping_reverse_s), m, reading_kind(text, kind), points, read_frame(text))
                for text, m, points in zip(texts, limits, each)]

    try:
        return {"toolpaths": await run_in_threadpool(run)}
    except Exception:
        raise _internal_error("Reading the NC programs' toolpaths")


@app.post("/cam/nc-toolpath")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def cam_nc_toolpath(
    request: Request,
    program: UploadFile = File(...),
    machine: str = Form(...),
    kind: str = Form("mill"),
    max_points: int = Form(200_000),
    peck_clearance_mm: float = Form(0.5),
    tapping_reverse_s: float = Form(0.0),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    An NC program's toolpath for the 3D viewer (cam/toolpath.py): runs of rapid or cutting motion by operation, each point with the
    machine time the tool reaches it (the same motion model as /cam/nc-time), arcs as chords within 0.05 mm, thinned to `max_points`.
    In the program's own coordinates: a lathe's are a radius and Z.
    """
    from cam.gcode import parse, reading_kind  # type: ignore
    from cam.motion import MachineLimits  # type: ignore
    from cam.toolpath import toolpath  # type: ignore

    if kind not in ("mill", "lathe", "wire"):
        raise HTTPException(status_code=422, detail="kind must be mill, lathe or wire")
    if not 1000 <= max_points <= 1_000_000:
        raise HTTPException(status_code=422, detail="max_points must be 1000 to 1000000")
    try:
        limits = MachineLimits(**NcMachine.model_validate_json(machine).model_dump())
    except Exception:
        raise HTTPException(status_code=422, detail="machine: the machine's dynamics as JSON (rapid_mm_min, max_feed_mm_min, accel_mm_s2, junction_deviation_mm, tool_change_s)")
    if min(limits.rapid_mm_min, limits.max_feed_mm_min, limits.accel_mm_s2) <= 0:
        raise HTTPException(status_code=422, detail="machine: speeds and acceleration must be positive")
    content = await program.read(NC_PROGRAM_MAX_BYTES + 1)
    if len(content) > NC_PROGRAM_MAX_BYTES:
        raise HTTPException(status_code=413, detail=f"the NC program is larger than {NC_PROGRAM_MAX_BYTES // (1024 * 1024)} MB")
    if b"\x00" in content[:65536]:
        raise HTTPException(status_code=422, detail="the file is not a text NC program")
    text = content.decode("utf-8", errors="replace")

    def run() -> Dict[str, Any]:
        from cam.generate import read_frame  # type: ignore
        # A program generated from the model carries its setup frame: its toolpath is then given in the model's coordinates.
        frame = read_frame(text)
        return toolpath(parse(text, kind, peck_clearance_mm, tapping_reverse_s), limits, reading_kind(text, kind), max_points, frame)

    try:
        return await run_in_threadpool(run)
    except Exception:
        raise _internal_error("Reading the NC program's toolpath")


# The reference workbook's cutting data for a part's material, as the backend sends them: a few ranges and the ball nose rows.
REFERENCE_CUTTING_MAX_CHARS = 20_000


def _reference_cutting(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    """The `reference` field of a generate call (cam/cutting_data.py within_reference): a JSON object, or None when absent."""
    if raw is None or raw == "":
        return None
    try:
        if len(raw) > REFERENCE_CUTTING_MAX_CHARS:
            raise ValueError
        data = json.loads(raw)
        if not isinstance(data, dict) or any(k not in ("material_class", "milling", "drilling", "tapping", "ball_nose") for k in data):
            raise ValueError
        if any(not isinstance(data.get(k) or {}, dict) for k in ("milling", "drilling", "tapping")):
            raise ValueError
        if not isinstance(data.get("ball_nose") or [], list) or len(data.get("ball_nose") or []) > 200:
            raise ValueError
        return data
    except (ValueError, TypeError):
        raise HTTPException(status_code=422, detail="reference must be a JSON object {material_class?, milling?, drilling?, tapping?, ball_nose?}")


@app.post("/cam/generate")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def cam_generate(
    request: Request,
    file: UploadFile = File(...),
    material: str = Form("steel"),
    max_rpm: float = Form(12000.0),
    max_feed_mm_min: float = Form(10000.0),
    kind: str = Form("mill"),
    threads: Optional[str] = Form(None),
    spindle_kw: Optional[float] = Form(None),
    stock_mm: Optional[str] = Form(None),
    stock_bore_mm: Optional[float] = Form(None),
    precision: Optional[str] = Form(None),
    turned: Optional[str] = Form(None),
    made_elsewhere: Optional[str] = Form(None),
    reference: Optional[str] = Form(None),
    material_assumed: bool = Form(False),
    _auth: None = Security(require_api_key),
) -> JSONResponse:
    """
    `turned` (kind lathe): what the drawing calls for on the turned diameters, which a model does not carry: a JSON list of
    {kind: "thread" or "knurl", diameter_mm, pitch_mm?, length_mm?, count?, label?} (cam/turning.py): threads turned, knurls rolled.
    `made_elsewhere`: the features another process of the part's route makes (a slot cut by wire EDM), a JSON list of lists of the
    indices of their faces in the model: neither cut nor estimated by these programs.
    `stock_mm`: the piece the part's material is bought as, a JSON list of its three sizes in mm (the quote's stock): milling cuts from it.
    `precision`: what the part's drawing asks for, a JSON object {ra_um?, tightest_mm?, holes?: [{diameter, span}], ream_smallest?}
    (cam/generate.py generate): reamed or fine bored holes, semi-finished walls and floors, the 3D surfaces' finish.
    `kind` lathe: the part's lathe programs instead (cam/turning.py), two ops about its turning axis.

    `threads`: the tapped (internal) threads the part calls for (its drawing's, and its model's tapped holes with drill_mm, the size the
    model draws them at), a JSON list of {size, nominal_mm, pitch_mm, count, length_mm?, drill_mm?}; milling matches them to the
    model's holes and taps them. Absent: neither the drawing nor the model's analysis says of any thread, no tapping.
    `spindle_kw`: the machine's spindle power, which caps the roughing removal rate (absent: an assumed machining centre's).

    A part's NC programs generated from its 3D model (cam/generate.py): 3-axis milling in setups (top, flipped bottom, a side for each
    direction with holes), as Fanuc-style G-code carrying its setup frame, so /cam/nc-time and /cam/nc-toolpath time and draw it like an
    uploaded program. `material` is a cutting-data group (aluminium, steel, stainless, titanium, cast_iron); the machine's spindle and
    feed limits clamp the cutting data. Says what it assumed and what it does not generate.

    The programs are kept under the model and everything asked of them (shared/kept_results.py), and planned by one request at a time:
    asked again, while they are planned or after, the same programs are given without planning them again.
    """
    from cam.generate import CUTTING, Thread, generate  # type: ignore

    called: Optional[List[Thread]] = None
    if threads is not None:
        try:
            raw = json.loads(threads)
            if not isinstance(raw, list) or len(raw) > 200:
                raise ValueError
            called = []
            for t in raw:
                nominal, pitch, count = float(t["nominal_mm"]), float(t["pitch_mm"]), int(t["count"])
                length, drill = t.get("length_mm"), t.get("drill_mm")
                if not (0.5 <= nominal <= 200 and 0.1 <= pitch <= 10 and pitch < nominal and 1 <= count <= 1000):
                    raise ValueError
                if length is not None and not (0 < float(length) <= 2000):
                    raise ValueError
                if drill is not None and not (0.3 <= float(drill) <= 200):
                    raise ValueError
                called.append(Thread(str(t["size"])[:40], nominal, pitch, count, float(length) if length is not None else None,
                                     float(drill) if drill is not None else None))
        except (ValueError, TypeError, KeyError, AttributeError):
            raise HTTPException(status_code=422, detail="threads must be a JSON list of {size, nominal_mm, pitch_mm, count, length_mm?, drill_mm?}")

    piece: Optional[List[float]] = None
    if stock_mm is not None:
        try:
            raw_piece = json.loads(stock_mm)
            piece = [float(v) for v in raw_piece]
            if len(piece) != 3 or not all(0 < v <= 20000 for v in piece):
                raise ValueError
        except (ValueError, TypeError):
            raise HTTPException(status_code=422, detail="stock_mm must be a JSON list of three sizes in mm")
    if stock_bore_mm is not None and not (piece and 0 < stock_bore_mm < min(piece[0], piece[1])):
        raise HTTPException(status_code=422, detail="stock_bore_mm must be a tube's bore in mm, inside the stock_mm section it is given with")

    precision_req: Optional[Dict[str, Any]] = None
    if precision is not None:
        try:
            raw_p = json.loads(precision)
            if not isinstance(raw_p, dict):
                raise ValueError
            ra, tight = raw_p.get("ra_um"), raw_p.get("tightest_mm")
            if ra is not None and not (0 <= float(ra) <= 100):
                raise ValueError
            if tight is not None and not (0 <= float(tight) <= 10):
                raise ValueError
            holes_p = raw_p.get("holes") or []
            if not isinstance(holes_p, list) or len(holes_p) > 500:
                raise ValueError
            precision_req = {
                "ra_um": float(ra) if ra is not None else None,
                "tightest_mm": float(tight) if tight is not None else None,
                "holes": [{"diameter": float(h["diameter"]), "span": float(h["span"])} for h in holes_p
                          if 0 < float(h["diameter"]) <= 2000 and 0 <= float(h["span"]) <= 10],
                "ream_smallest": bool(raw_p.get("ream_smallest")),
            }
        except (ValueError, TypeError, KeyError, AttributeError):
            raise HTTPException(status_code=422, detail="precision must be a JSON object {ra_um?, tightest_mm?, holes?: [{diameter, span}], ream_smallest?}")

    on_diameters: List[Dict[str, Any]] = []
    if turned is not None:
        try:
            raw_t = json.loads(turned)
            if not isinstance(raw_t, list) or len(raw_t) > 200:
                raise ValueError
            for t in raw_t:
                diameter, pitch, length, count = float(t["diameter_mm"]), t.get("pitch_mm"), t.get("length_mm"), int(t.get("count") or 1)
                if t["kind"] not in ("thread", "knurl") or not (0.5 <= diameter <= 5000 and 1 <= count <= 1000):
                    raise ValueError
                if pitch is not None and not (0.1 <= float(pitch) <= 10 and float(pitch) < diameter):
                    raise ValueError
                if length is not None and not (0 < float(length) <= 20000):
                    raise ValueError
                on_diameters.append({"kind": t["kind"], "diameter": diameter, "count": count, "label": str(t.get("label") or "")[:60],
                                     "pitch": float(pitch) if pitch is not None else None,
                                     "length": float(length) if length is not None else None})
        except (ValueError, TypeError, KeyError, AttributeError):
            raise HTTPException(status_code=422, detail="turned must be a JSON list of {kind: thread or knurl, diameter_mm, pitch_mm?, length_mm?, count?, label?}")

    other_process: List[List[int]] = []
    if made_elsewhere is not None:
        try:
            raw_m = json.loads(made_elsewhere)
            if not isinstance(raw_m, list) or len(raw_m) > 2000:
                raise ValueError
            other_process = [[int(f) for f in group] for group in raw_m if isinstance(group, list) and 0 < len(group) <= 2000]
            if len(other_process) != len(raw_m) or any(f < 0 for group in other_process for f in group):
                raise ValueError
        except (ValueError, TypeError):
            raise HTTPException(status_code=422, detail="made_elsewhere must be a JSON list of lists of face indices")

    reference_data = _reference_cutting(reference)

    if kind not in ("mill", "lathe"):
        raise HTTPException(status_code=422, detail="kind must be mill or lathe")
    if material not in CUTTING:
        raise HTTPException(status_code=422, detail=f"material must be one of {', '.join(sorted(CUTTING))}")
    if spindle_kw is not None and not (0.5 <= spindle_kw <= 500.0):
        raise HTTPException(status_code=422, detail="spindle_kw must be 0.5 to 500")
    if not (100.0 <= max_rpm <= 100_000.0) or not (100.0 <= max_feed_mm_min <= 200_000.0):
        raise HTTPException(status_code=422, detail="max_rpm must be 100 to 100000 and max_feed_mm_min 100 to 200000")
    file_validator: FileValidator = request.app.state.file_validator
    file_ext, content = read_checked_upload(file, file_validator)
    results: KeptResults = request.app.state.cam_results
    result_key = analysis_key(
        hashlib.sha256(content).hexdigest(), cam=kind, material=material, max_rpm=max_rpm, max_feed_mm_min=max_feed_mm_min,
        threads=threads, spindle_kw=spindle_kw, stock_mm=stock_mm, stock_bore_mm=stock_bore_mm, precision=precision, turned=turned,
        made_elsewhere=made_elsewhere, reference=reference, material_assumed=material_assumed,
    )
    paths: List[str] = []
    with results.once(result_key):
        kept = results.get(result_key)
        if kept is not None:
            logger.info(f"NC programs of {file.filename} answered from the kept result {result_key[:12]}")
            return JSONResponse(content=kept)
        # A slot is held only while the programs are planned (analysis_gate): a kept answer, and a request waiting for one, hold none.
        with holding_analysis_slot():
            try:
                with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
                    paths.append(temp_step.name)
                    temp_step.write(content)
                try:
                    file_validator.validate_file(paths[0], file.filename)
                except FileValidationError as e:
                    raise HTTPException(status_code=400, detail=str(e))
                if file_ext == '.sldprt':
                    try:
                        paths.append(sldprt_converter.convert(paths[0], config.temp_dir))
                    except RuntimeError as e:
                        raise HTTPException(status_code=422, detail=str(e))
                try:
                    shape = StepReader().read(paths[-1])
                except Exception:
                    raise _internal_error("Reading the STEP file", status_code=422)
                try:
                    if kind == "lathe":
                        from cam.turning import generate_turning  # type: ignore
                        # A lathe's piece is a bar: its section (twice) then its length, with a tube's bore beside it.
                        bar = (max(piece[0], piece[1]), piece[2], stock_bore_mm or 0.0) if piece else None
                        programs = generate_turning(shape, material, max_rpm, max_feed_mm_min, bar, called, on_diameters, other_process)
                    else:
                        programs = generate(shape, material, max_rpm, max_feed_mm_min, called, spindle_kw, piece, precision_req,
                                            made_elsewhere=other_process, reference=reference_data, material_assumed=material_assumed)
                except ValueError as e:
                    raise HTTPException(status_code=422, detail=str(e))
                except Exception:
                    raise _internal_error("Generating the NC programs")
                answer = jsonable_encoder(programs)
                results.put(result_key, answer)
                return JSONResponse(content=answer)
            finally:
                cleanup_files(*paths)


# A part's slots cut by wire: a route has a handful, a die plate some dozens.
WIRE_MAX_SLOTS = 500


@app.post("/cam/generate-wire")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def cam_generate_wire(
    request: Request,
    file: UploadFile = File(...),
    slots: str = Form(...),
    wire_mm: Optional[float] = Form(None),
    _auth: None = Security(require_api_key),
) -> JSONResponse:
    """
    The wire EDM programs of the slots a part's route cuts by wire (cam/wire_edm.py): one program for each direction the wire cuts
    along, each slot an operation in it.

    `slots`: a JSON list of {key, label, faces, thickness_mm, passes}: the caller's key for the slot, its label, the indices of its
    faces in the model, the wall the wire goes through, and its passes in order, each {name, feed_mm_min} (the rough cut, then each
    skim, at the feed the part's costing works out from the machine's technology table and that wall).
    `wire_mm`: the wire's diameter, written in the program's heading; absent, the machine's own.

    A slot a straight wire cannot cut as stated (it has a floor, its walls taper, its wall is not the thickness given, it is a slit)
    is returned in `not_generated` with why, and is given no path.
    """
    import json as _json
    from cam.wire_edm import WirePass, WireSlot, generate_wire  # type: ignore
    try:
        raw = _json.loads(slots)
        if not isinstance(raw, list) or not 1 <= len(raw) <= WIRE_MAX_SLOTS:
            raise ValueError
        asked = []
        for one in raw:
            faces = tuple(int(f) for f in one["faces"])
            passes = tuple(WirePass(str(p["name"])[:40], float(p["feed_mm_min"])) for p in one["passes"])
            thickness = float(one["thickness_mm"])
            if (not 1 <= len(faces) <= 2000 or any(f < 0 for f in faces) or not 1 <= len(passes) <= 10
                    or any(not (0 < p.feed_mm_min <= 10_000) for p in passes) or not (0 < thickness <= 2000)):
                raise ValueError
            asked.append(WireSlot(str(one["key"])[:80], str(one.get("label") or "slot")[:200], faces, thickness, passes))
    except (ValueError, TypeError, KeyError, AttributeError):
        raise HTTPException(status_code=422, detail="slots must be a JSON list of {key, label, faces, thickness_mm, passes: [{name, feed_mm_min}]}")
    if wire_mm is not None and not (0.02 <= wire_mm <= 1.0):
        raise HTTPException(status_code=422, detail="wire_mm must be 0.02 to 1")
    file_validator: FileValidator = request.app.state.file_validator
    file_ext, content = read_checked_upload(file, file_validator)
    results: KeptResults = request.app.state.cam_results
    result_key = analysis_key(hashlib.sha256(content).hexdigest(), cam="wire", slots=slots, wire_mm=wire_mm)
    paths: List[str] = []
    with results.once(result_key):
        kept = results.get(result_key)
        if kept is not None:
            return JSONResponse(content=kept)
        with holding_analysis_slot():
            try:
                with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
                    paths.append(temp_step.name)
                    temp_step.write(content)
                try:
                    file_validator.validate_file(paths[0], file.filename)
                except FileValidationError as e:
                    raise HTTPException(status_code=400, detail=str(e))
                if file_ext == '.sldprt':
                    try:
                        paths.append(sldprt_converter.convert(paths[0], config.temp_dir))
                    except RuntimeError as e:
                        raise HTTPException(status_code=422, detail=str(e))
                try:
                    shape = StepReader().read(paths[-1])
                except Exception:
                    raise _internal_error("Reading the STEP file", status_code=422)
                try:
                    programs = generate_wire(shape, asked, wire_mm)
                except Exception:
                    raise _internal_error("Generating the wire EDM programs")
                answer = jsonable_encoder(programs)
                results.put(result_key, answer)
                return JSONResponse(content=answer)
            finally:
                cleanup_files(*paths)


class DrawingCamRequest(BaseModel):
    form: Dict[str, Any]
    features: List[Dict[str, Any]] = []
    material: str = "steel"
    max_rpm: float = 12000.0
    max_feed_mm_min: float = 10000.0
    spindle_kw: Optional[float] = None
    # The reference workbook's cutting data for the material and whether the material was recognised (as /cam/generate takes them).
    reference: Optional[Dict[str, Any]] = None
    material_assumed: bool = False


@app.post("/cam/generate-from-drawing")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def cam_generate_from_drawing(
    request: Request,
    body: DrawingCamRequest,
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    A part's NC programs planned from its 2D drawing alone (cam/drawing_cam.py), to estimate its cycle time when it has no 3D model:
    `form` a block {kind: block, length_mm, width_mm, height_mm} or a turned part {kind: turned, segments: [{diameter_mm, length_mm}]
    from the front end, bore_diameter_mm?, bore_depth_mm?}; `features` [{kind: pocket|slot|step|hole, face: top|bottom|front|back|left|
    right, count?, length_mm?, width_mm?, depth_mm? (absent: through), corner_radius_mm?, diameter_mm?, thread?: {size, nominal_mm,
    pitch_mm, length_mm?}, ream?}]. The same planner, cutting data and G-code writer as /cam/generate, so /cam/nc-time and /cam/nc-times
    time the programs on any machine. The programs carry no model frame and say they are an estimate; feature positions are assumed.
    """
    from cam.drawing_cam import generate_from_drawing  # type: ignore
    from cam.generate import CUTTING  # type: ignore

    if body.material not in CUTTING:
        raise HTTPException(status_code=422, detail=f"material must be one of {', '.join(sorted(CUTTING))}")
    if body.spindle_kw is not None and not (0.5 <= body.spindle_kw <= 500.0):
        raise HTTPException(status_code=422, detail="spindle_kw must be 0.5 to 500")
    if not (100.0 <= body.max_rpm <= 100_000.0) or not (100.0 <= body.max_feed_mm_min <= 200_000.0):
        raise HTTPException(status_code=422, detail="max_rpm must be 100 to 100000 and max_feed_mm_min 100 to 200000")
    try:
        return generate_from_drawing(body.form, body.features, body.material, body.max_rpm, body.max_feed_mm_min, body.spindle_kw,
                                     body.reference, body.material_assumed)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception:
        raise _internal_error("Planning the NC programs from the drawing")


@app.post("/analyze/assembly")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def analyze_assembly(
    request: Request,
    files: List[UploadFile] = File(...),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    One product from one or more STEP files: the assembly tree (instances of the same part collapse into a quantity),
    and each distinct part measured once. Contract: contract/assembly.schema.json. A file that cannot be read makes
    the result `partial` instead of failing the call.
    """
    paths: List[str] = []
    try:
        named = _stage_step_uploads(request, files, paths)
        with telemetry.stage("assembly_analysis"):
            return build_report(named)
    finally:
        cleanup_files(*paths)


@app.post("/assembly/interference")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def assembly_interference(
    request: Request,
    files: List[UploadFile] = File(...),
    contacts: bool = Form(False, description="Also tell, for each pair sharing no volume, whether it touches or stands clear (slower)"),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    Which placed part instances of one product overlap in volume (interference, with its volume, centre and extent) and which only
    touch. Send the same files as to /analyze/assembly. Bounded in instances, pairs and time: past a bound the result is `partial`
    and says how many pairs were not checked. Contract: contract/interference.schema.json.
    """
    paths: List[str] = []
    try:
        named = _stage_step_uploads(request, files, paths)
        with telemetry.stage("assembly_interference"):
            return interference_report(named, contacts_wanted=contacts)
    finally:
        cleanup_files(*paths)


@app.post("/assembly/interference/tree")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def assembly_interference_tree(
    request: Request,
    files: List[UploadFile] = File(...),
    tree: str = Form(..., description="JSON: the assembly as a tree of nodes {name, kind, placements, children, file}"),
    contacts: bool = Form(False, description="Also tell, for each pair sharing no volume, whether it touches or stands clear (slower)"),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    Interference of an assembly whose own file is not kept: one STEP file per distinct part (`files`), and the tree that places them
    (`tree`; shared/assembly_clash.tree_assembly). The same check and result as /assembly/interference.
    """
    try:
        described = json.loads(tree)
    except ValueError:
        raise HTTPException(status_code=400, detail="tree must be JSON")
    paths: List[str] = []
    try:
        named = _stage_step_uploads(request, files, paths)
        with telemetry.stage("assembly_interference"):
            return tree_interference_report(described, {name: path for name, path in named}, contacts_wanted=contacts)
    except TreeError as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        cleanup_files(*paths)


@app.post("/assembly/parts")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def export_assembly_parts(
    request: Request,
    files: List[UploadFile] = File(...),
    parts: str = Form(..., description="JSON array of part ids from /analyze/assembly"),
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> FileResponse:
    """
    A zip with one STEP file per requested part (`<id with ':' as '_'>.step`), so a part that exists only inside an
    assembly file can be stored and analysed on its own. Send the same files, in the same order, as to /analyze/assembly.
    """
    try:
        wanted = json.loads(parts)
    except ValueError:
        raise HTTPException(status_code=400, detail="parts must be a JSON array of part ids")
    if not isinstance(wanted, list) or not all(isinstance(p, str) for p in wanted) or not wanted:
        raise HTTPException(status_code=400, detail="parts must be a non-empty JSON array of part ids")
    paths: List[str] = []
    fd, zip_path = tempfile.mkstemp(suffix=".zip", dir=config.temp_dir)
    os.close(fd)
    try:
        named = _stage_step_uploads(request, files, paths)
        with telemetry.stage("assembly_analysis"):
            export_parts(named, wanted, zip_path, config.temp_dir)
    except UnknownPartError as e:
        cleanup_files(zip_path)
        raise HTTPException(status_code=400, detail=str(e))
    except BaseException:
        cleanup_files(zip_path)
        raise
    finally:
        cleanup_files(*paths)
    return FileResponse(zip_path, media_type="application/zip", filename="parts.zip", background=BackgroundTask(cleanup_files, zip_path))


@app.post("/nest")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
def nest_true_shape(
    request: Request,
    body: NestRequest,
    _auth: None = Security(require_api_key),
    _slot: None = Depends(analysis_slot),
) -> Dict[str, Any]:
    """
    True (real polygon) 2D nesting placement -- visualization only, NOT a
    material-cost source (see nesting.py's own module docstring for the
    full rationale). Deliberately separate from /analyze/geometry: this
    takes already-extracted outline/hole geometry as input rather than a
    CAD file, since sheet size/quantity/kerf/margin are order-time
    parameters, not CAD-static ones -- recomputing here is cheap and never
    needs the original file.
    """
    from sheet_metal import nesting

    logger.info(
        f"[nest] request: outline_points={len(body.outline_points_mm)} holes={len(body.holes_mm)} "
        f"sheet={body.sheet_width_mm}x{body.sheet_length_mm}mm qty={body.quantity} "
        f"kerf={body.kerf_mm}mm margin={body.edge_margin_mm}mm"
    )
    result, reason = nesting.compute_true_nest(
        outline_points_mm=body.outline_points_mm,
        holes_mm=[h.model_dump() for h in body.holes_mm],
        sheet_width_mm=body.sheet_width_mm,
        sheet_length_mm=body.sheet_length_mm,
        quantity=body.quantity,
        kerf_mm=body.kerf_mm,
        edge_margin_mm=body.edge_margin_mm,
        allowed_rotations_deg=body.allowed_rotations_deg,
    )
    if result is None:
        # Real, disclosed failure (degenerate/oversized outline, or the
        # sheet's usable area is non-positive) -- never a fabricated layout.
        logger.warning(f"[nest] failed: {reason}")
        raise HTTPException(status_code=422, detail=f"Could not compute a true nest: {reason}")
    logger.info(f"[nest] success: parts_per_sheet={result['parts_per_sheet']} utilization_pct={result['utilization_pct']} capped={result['capped']}")
    return result


# ============================================================================
# PRINTED CIRCUIT BOARDS (Gerber, Excellon, drill report, Pick Place)
# ============================================================================

def _board_request_id(request: Request) -> str:
    return request.headers.get("x-request-id") or "-"


async def _board_inputs(files: List[UploadFile], manifest_text: str):
    """(files, manifest), or the refusal of the request."""
    manifest = parse_manifest(manifest_text)
    if isinstance(manifest, Refusal):
        return manifest
    inputs = await read_board_files(files, manifest.roles, config.max_board_files, config.max_file_size_bytes)
    return inputs if isinstance(inputs, Refusal) else (inputs, manifest)


@app.post("/extract/board")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def extract_board_set(
    request: Request,
    files: List[UploadFile] = File(...),
    manifest: str = Form(...),
    _auth: None = Security(require_api_key),
) -> JSONResponse:
    """A board set (several files, described by a JSON manifest) -> the board feature graph with per-field provenance,
    the documents read for review and a report of each file. Nothing is estimated: what the files do not state is
    `unresolved`. A refusal of the files is a 422 with a code and an error id, never the files' content."""
    read = await _board_inputs(files, manifest)
    if isinstance(read, Refusal):
        return read.response()
    inputs, described = read
    try:
        # A refusal of the files (ExtractionError, unreadable file) is an outcome "rejected", not a failure.
        with telemetry.stage("extract_board", expected=(ExtractionError, ValueError)):
            result = await run_in_threadpool(extract_board, inputs, described.lookups, described.supplied, described.tier)
    except ExtractionError:
        return refused("extraction_failed", "The board files could not be extracted.", _board_request_id(request))
    except ValueError:  # a file that cannot be read
        return refused("unreadable_file", "A board file could not be read.", _board_request_id(request))
    except Exception:
        raise _internal_error("Board extraction")
    logger.info(f"[board] extracted a set of {len(inputs)} files")
    return JSONResponse(content={"graph": result.graph, "documents": result.documents, "filesReport": result.files_report})


@app.post("/render/board")
@limiter.limit(f"{config.rate_limit_per_minute}/minute")
async def render_board_set(
    request: Request,
    files: List[UploadFile] = File(...),
    manifest: str = Form(...),
    _auth: None = Security(require_api_key),
) -> JSONResponse:
    """The layers of a board set drawn on one shared frame (SVG, millimetres), with the parts and holes positioned on it."""
    read = await _board_inputs(files, manifest)
    if isinstance(read, Refusal):
        return read.response()
    inputs, described = read
    try:
        with telemetry.stage("render_board", expected=(ExtractionError, ValueError)):
            preview = await run_in_threadpool(render_board, inputs, described.lookups.placement_layers)
    except ExtractionError:
        return refused("render_failed", "The board layers could not be drawn.", _board_request_id(request))
    except Exception:
        raise _internal_error("Board drawing")
    logger.info(f"[board] drew {len(preview['layers'])} layers")
    return JSONResponse(content=preview)


@app.get("/memory/usage-report")
async def get_memory_usage_report(
    request: Request,
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    Get comprehensive memory usage and performance report
    
    Returns detailed statistics about:
    - Current memory utilization
    - Cache performance metrics  
    - Optimization statistics
    - Active processing tasks
    """
    memory_optimizer: AdvancedCADMemoryOptimizer = request.app.state.memory_optimizer
    
    try:
        report = memory_optimizer.get_memory_usage_report()
        
        return {
            "success": True,
            "service_info": {
                "version": memory_optimizer.VERSION,
                "capabilities": [
                    "Advanced Geometry Analysis",
                    "DFM Analysis with AI Insights", 
                    "Memory Optimization (50-80% reduction)",
                    "Real-time Manufacturing Recommendations",
                    "Intelligent Caching and LOD Generation"
                ]
            },
            "memory_report": report
        }
        
    except Exception as e:
        logger.error(f"Failed to generate memory report: {str(e)}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to generate memory usage report")


@app.post("/optimize/memory")
@limiter.limit(f"{config.rate_limit_per_minute}/minute") 
async def optimize_memory_only(
    request: Request,
    file: UploadFile = File(...),
    strategy: str = Form("balanced"),
    _auth: None = Security(require_api_key),
) -> Dict[str, Any]:
    """
    Memory-focused optimization without full DFM analysis
    
    Faster endpoint optimized for memory reduction scenarios where
    detailed DFM analysis is not required.
    
    Args:
        request: FastAPI request
        file: STEP/IGES file to optimize
        strategy: Optimization strategy (aggressive/balanced/conservative)
        
    Returns:
        Memory optimization metrics and recommendations
    """
    memory_optimizer: AdvancedCADMemoryOptimizer = request.app.state.memory_optimizer
    file_validator: FileValidator = request.app.state.file_validator
    
    logger.info(f"Received memory optimization request: {file.filename}")
    
    step_path = None
    file_ext, content = read_checked_upload(file, file_validator)

    try:
        # Process file similar to analysis endpoint but focus on memory optimization
        with tempfile.NamedTemporaryFile(delete=False, suffix=file_ext, dir=config.temp_dir, mode="wb") as temp_step:
            step_path = temp_step.name
            file_hash = hashlib.sha256(content).hexdigest()
            temp_step.write(content)
            temp_step.flush()
        
        # Validate file
        validated_ext, file_size = file_validator.validate_file(step_path, file.filename)
        
        # Read STEP file
        step_reader = StepReader()
        shape = step_reader.read(step_path)
        
        optimization_result = memory_optimizer.analyze_and_optimize(
            shape=shape,
            file_path=step_path,
            strategy=strategy,
            force_reanalysis=False,
            file_hash=file_hash
        )
        
        return {
            "success": True,
            "original_filename": file.filename,
            "optimization_strategy": strategy,
            "memory_optimization": {
                "original_size_kb": optimization_result.memory_metrics.original_size_kb,
                "optimized_size_kb": optimization_result.memory_metrics.optimized_size_kb,
                "memory_reduction_percent": optimization_result.memory_metrics.memory_reduction_percent,
                "compression_ratio": optimization_result.memory_metrics.compression_ratio,
                "processing_time_ms": optimization_result.memory_metrics.processing_time_ms
            },
            "performance": {
                "lod_levels_generated": optimization_result.lod_levels_generated,
                "cache_efficiency": optimization_result.memory_metrics.cache_efficiency
            },
            "recommendations": optimization_result.recommendations
        }
        
    except FileValidationError as e:
        cleanup_files(step_path)
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        cleanup_files(step_path)
        raise _internal_error("Memory optimization")
    finally:
        cleanup_files(step_path)


# ============================================================================
# ERROR HANDLERS
# ============================================================================

@app.exception_handler(CADEngineException)
async def cad_engine_exception_handler(request: Request, exc: CADEngineException):
    """Handle CAD engine specific exceptions"""
    logger.error(f"CAD Engine error: {str(exc)}")
    return JSONResponse(
        status_code=422,
        content={
            "error": "CAD Engine Error",
            "detail": str(exc),
            "type": exc.__class__.__name__
        }
    )

# ============================================================================
# MAIN
# ============================================================================

if __name__ == "__main__":
    logger.info(f"Starting CAD Engine on {config.host}:{config.port}")
    
    uvicorn.run(
        "main:app",
        host=config.host,
        port=config.port,
        reload=False,
        log_level=config.log_level.lower(),
        access_log=True
    )
