"""
File validation utilities

Provides security-focused file validation including magic number checking
"""

import os
from pathlib import Path
from typing import BinaryIO, Set, Tuple

from shared.exceptions import FileSizeExceededError, InvalidFileTypeError


# STEP file magic numbers (file signatures)
STEP_MAGIC_NUMBERS = [
    b'ISO-10303-21;',  # Standard STEP header
    b'ISO-10303-28;',  # XML STEP
]

# Allowed file extensions. IGES is not here: StepReader has only a
# STEPControl_Reader, and a real IGES file has no ISO-10303 header, so it was
# listed but always rejected. SLDPRT is converted to STEP first
# (sldprt_converter: SolidWorks COM or FreeCAD on the host, else a 422).
ALLOWED_EXTENSIONS = {'.step', '.stp', '.sldprt'}

# Extensions that bypass STEP magic number check (proprietary binary formats)
BINARY_NATIVE_EXTENSIONS = {'.sldprt'}

# IGES is read for one thing only: the mesh a browser shows (POST /convert/step-to-stl, shared/services.py IgesReader). Nothing
# is analysed from it, so the analysis routes keep ALLOWED_EXTENSIONS and still refuse it.
IGES_EXTENSIONS = {'.igs', '.iges'}
CONVERTIBLE_EXTENSIONS = ALLOWED_EXTENSIONS | IGES_EXTENSIONS


def looks_like_iges(header: bytes) -> bool:
    """An IGES file is fixed 80-column records whose 73rd column names the section; the first record is the Start section ('S'),
    or the Flag section ('C') of the compressed form."""
    first_line = header.split(b'\n', 1)[0].rstrip(b'\r')
    return len(first_line) >= 73 and first_line[72:73] in (b'S', b'C')


class FileValidator:
    """Validates uploaded files for security and compatibility"""
    
    def __init__(self, max_file_size_bytes: int):
        """
        Initialize file validator
        
        Args:
            max_file_size_bytes: Maximum allowed file size in bytes
        """
        self.max_file_size_bytes = max_file_size_bytes

    def read_upload(self, stream: BinaryIO, filename: str | None, allowed: Set[str] = ALLOWED_EXTENSIONS) -> Tuple[str, bytes]:
        """
        Check an upload's extension and size before anything is written to disk.

        The extension is checked first, so a temp file is only ever created with an allowed suffix, and at most one byte past
        the limit is read, so an oversized upload is refused without being buffered whole. The content (magic number) is
        still checked afterwards by validate_file on the written file.

        Returns:
            (lowercase allowed extension, content)

        Raises:
            InvalidFileTypeError: extension not allowed
            FileSizeExceededError: content larger than the limit
        """
        file_ext = self.validate_file_extension(filename or '', allowed)
        content = stream.read(self.max_file_size_bytes + 1)
        if len(content) > self.max_file_size_bytes:
            max_mb = self.max_file_size_bytes / (1024 * 1024)
            raise FileSizeExceededError(f"File exceeds maximum allowed size {max_mb:.2f}MB")
        return file_ext, content

    def validate_file_size(self, file_path: str) -> None:
        """
        Validate file size
        
        Args:
            file_path: Path to file
            
        Raises:
            FileSizeExceededError: If file exceeds size limit
        """
        file_size = os.path.getsize(file_path)
        
        if file_size > self.max_file_size_bytes:
            max_mb = self.max_file_size_bytes / (1024 * 1024)
            actual_mb = file_size / (1024 * 1024)
            raise FileSizeExceededError(
                f"File size {actual_mb:.2f}MB exceeds maximum allowed size {max_mb:.2f}MB"
            )
    
    def validate_file_extension(self, filename: str, allowed: Set[str] = ALLOWED_EXTENSIONS) -> str:
        """
        Validate file extension
        
        Args:
            filename: Original filename
            allowed: The extensions this route reads (the analysis routes' by default)
            
        Returns:
            Lowercase file extension
            
        Raises:
            InvalidFileTypeError: If extension is not allowed
        """
        file_ext = Path(filename).suffix.lower()
        
        if file_ext not in allowed:
            raise InvalidFileTypeError(
                f"Invalid file type: {file_ext}. Supported: {', '.join(sorted(allowed))}"
            )
        
        return file_ext
    
    def validate_magic_number(self, file_path: str, file_ext: str = '') -> None:
        """
        Validate file content using magic number (file signature)

        This prevents users from uploading malicious files with renamed extensions.
        Proprietary binary formats (e.g. .sldprt) bypass the STEP header check.

        Args:
            file_path: Path to file
            file_ext: Lowercase file extension (used to skip check for native formats)

        Raises:
            InvalidFileTypeError: If file signature doesn't match STEP format
        """
        if file_ext in BINARY_NATIVE_EXTENSIONS:
            return

        try:
            # Read first 512 bytes for magic number check
            with open(file_path, 'rb') as f:
                header = f.read(512)

            if file_ext in IGES_EXTENSIONS:
                if not looks_like_iges(header):
                    raise InvalidFileTypeError(
                        "File content does not match IGES format. "
                        "Please upload a valid IGES file."
                    )
                return

            # Check for STEP magic numbers
            is_valid = any(
                magic_num in header
                for magic_num in STEP_MAGIC_NUMBERS
            )

            if not is_valid:
                raise InvalidFileTypeError(
                    "File content does not match STEP format. "
                    "Please upload a valid STEP file."
                )

        except IOError as e:
            raise InvalidFileTypeError(f"Cannot read file for validation: {str(e)}")
    
    def validate_file(self, file_path: str, filename: str, allowed: Set[str] = ALLOWED_EXTENSIONS) -> Tuple[str, int]:
        """
        Perform complete file validation
        
        Args:
            file_path: Path to uploaded file
            filename: Original filename
            
        Returns:
            Tuple of (file_extension, file_size)
            
        Raises:
            FileValidationError: If any validation fails
        """
        # 1. Validate extension
        file_ext = self.validate_file_extension(filename, allowed)

        # 2. Validate size
        self.validate_file_size(file_path)

        # 3. Validate magic number (content); skipped for native binary formats
        self.validate_magic_number(file_path, file_ext)
        
        # Return validated info
        file_size = os.path.getsize(file_path)
        return file_ext, file_size
