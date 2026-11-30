# Python CAD Engine - Production Dockerfile with Conda
# Uses OpenCascade Technology (OCCT) for STEP file processing

# The Parasolid parser (parasolid-kit, pinned in requirements.txt) as a wheel for this processor. It publishes wheels for x86-64
# Linux only, so on ARM it is built from its source here (a Rust build of a few minutes), and the image below gets the wheel and
# no compiler. On x86-64 this stage only downloads the published wheel.
FROM continuumio/miniconda3:26.7.1-1@sha256:eca594d684f495c1a02beff33a9fab53aec8c5830eaf431bb149912dc6c9e4c1 AS parasolid-wheel
WORKDIR /build
COPY requirements.txt ./
RUN if [ "$(uname -m)" != "x86_64" ]; then \
        apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/* \
        && conda install -y -q -n base -c conda-forge "rust=1.99.1" && conda clean -afy; \
    fi \
    && pip wheel --no-cache-dir --no-deps --wheel-dir /wheels "$(grep -E '^parasolid-kit==' requirements.txt)"

FROM continuumio/miniconda3:26.7.1-1@sha256:eca594d684f495c1a02beff33a9fab53aec8c5830eaf431bb149912dc6c9e4c1

# Install system dependencies
# libmagic1 provides the native shared library required by python-magic
# This container parses untrusted uploaded CAD files, so OS packages are brought to their patched versions at build time.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && apt-get install -y --no-install-recommends \
    curl \
    libgomp1 \
    libmagic1 \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Create conda environment with pythonocc-core. Python 3.12: the board-file parser (gerbonara 1.6, pcb/) needs it, and
# pythonocc-core 7.8.1.1 ships cp312 builds on conda-forge.
RUN conda create -n cad-env python=3.12 -y && \
    conda install -n cad-env -c conda-forge pythonocc-core=7.8.1.1 -y && \
    conda clean -afy

# conda's own base environment is never used to run the service (that is cad-env), but it ships in the image, so it is brought to
# its patched versions too.
RUN conda update -y -n base -c conda-forge --all && conda clean -afy

# Activate conda environment and install additional packages
SHELL ["conda", "run", "-n", "cad-env", "/bin/bash", "-c"]
# Copy requirements first so pip layer is cached independently of source changes
COPY requirements.txt ./

# Every Python dependency except pythonocc-core comes from requirements.txt, the
# one pinned list (and the one dependency scanners read), so the image runs
# exactly the versions that are declared and patched. It used to conda-install
# its own older pins here (python-multipart 0.0.6, fastapi 0.109) and copy
# requirements.txt without using it.
# python-magic-bin / pywin32 carry Windows-only markers; libmagic1 is installed above.
# The wheel built (or downloaded) above is what pip installs for parasolid-kit: the version is the one pinned in requirements.txt.
COPY --from=parasolid-wheel /wheels /tmp/wheels
RUN conda run -n cad-env pip install --no-cache-dir --find-links /tmp/wheels -r requirements.txt && rm -rf /tmp/wheels

# Copy all application source (feature extractors, converters)
COPY . .

# No .env file is created in the image: every setting comes from the environment (docker-compose.prod.yml), with defaults in
# shared/config.py. A baked file would hide which value wins and can drift from what compose sets.
# Create temp directory for CAD conversions
RUN mkdir -p /tmp/cad-files /app/logs

# The running service needs no package installer. Removing pip from both environments also removes the copies of urllib3 and
# msgpack that pip vendors (they are scanned and reported even though nothing at runtime uses them).
RUN conda remove -y --force -n cad-env pip setuptools wheel; conda remove -y --force -n base pip setuptools wheel; conda clean -afy; true

# Run as an unprivileged user: this process parses untrusted uploaded CAD files.
RUN useradd --system --uid 10002 --create-home --home-dir /home/cad cad && chown -R cad:cad /app /tmp/cad-files /home/cad
USER cad
ENV HOME=/home/cad

# Expose port
EXPOSE 5055

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:5055/health || exit 1

# Run with conda environment
CMD ["conda", "run", "--no-capture-output", "-n", "cad-env", "python", "main.py"]
