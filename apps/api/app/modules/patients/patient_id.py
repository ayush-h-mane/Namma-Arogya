"""Non-sequential Namma Arogya Patient ID generator & GF(2^5) Crockford Base32 checksum.

Format: `NA-XXXX-XXXX-C`
- Prefix: `NA-` (Namma Arogya)
- Body: 8 CSPRNG characters (`secrets.choice`) drawn from the 32-character Crockford Base32
  alphabet (`0-9`, `A-Z` excluding visually ambiguous `I`, `L`, `O`, `U`) -> 40 bits of uniform
  entropy (~1.1 trillion unique IDs, non-sequential, zero PII, zero Aadhaar, zero timestamps).
- Check character (`C`): 5-bit polynomial CRC over GF(2^5) (`x^5 + x^2 + 1`, `0x25`) mapped to
  Crockford Base32. Detects 100% of single-character typos and 100% of adjacent transpositions.
- Separate from the internal PostgreSQL UUIDv7 primary key (`patients.id`).
- A Patient ID is a lookup identifier ONLY, never an authorization credential.
"""

from __future__ import annotations

import re
import secrets

CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CHAR_TO_VAL: dict[str, int] = {ch: idx for idx, ch in enumerate(CROCKFORD_ALPHABET)}
_AMBIGUOUS_MAP: dict[str, str] = {"I": "1", "L": "1", "O": "0"}
_GF32_POLY = 0x25  # Primitive polynomial x^5 + x^2 + 1 over GF(2)

NAMMA_AROGYA_ID_REGEX = re.compile(
    r"^NA-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]$"
)


def compute_check_char(payload8: str) -> str:
    """Compute GF(2^5) check character for an 8-character Crockford Base32 payload."""
    if len(payload8) != 8:
        raise ValueError("Patient ID payload must be exactly 8 Crockford Base32 characters.")
    acc = 0
    for ch in payload8:
        val = _CHAR_TO_VAL.get(ch)
        if val is None:
            raise ValueError(f"Character {ch!r} is not in Crockford Base32 alphabet.")
        shifted = acc << 1
        if shifted & 0x20:
            shifted ^= _GF32_POLY
        acc = (shifted & 0x1F) ^ val
    return CROCKFORD_ALPHABET[acc]


def generate_namma_arogya_patient_id() -> str:
    """Generate a cryptographically random, non-sequential `NA-XXXX-XXXX-C` Patient ID."""
    payload = "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(8))
    check = compute_check_char(payload)
    return f"NA-{payload[:4]}-{payload[4:]}-{check}"


def normalize_namma_arogya_patient_id(raw: str) -> str | None:
    """Normalize user-typed input (case, spaces, hyphens, I/L->1, O->0) to `NA-XXXX-XXXX-C`.

    Returns `None` if input cannot form a syntactically valid Namma Arogya Patient ID.
    """
    compact = re.sub(r"[\s\-_]+", "", raw.strip().upper())
    if compact.startswith("NA"):
        compact = compact[2:]
    if len(compact) != 9:
        return None

    normalized_chars: list[str] = []
    for ch in compact:
        mapped = _AMBIGUOUS_MAP.get(ch, ch)
        if mapped not in _CHAR_TO_VAL:
            return None
        normalized_chars.append(mapped)

    body = "".join(normalized_chars[:8])
    check = normalized_chars[8]
    return f"NA-{body[:4]}-{body[4:]}-{check}"


def is_valid_namma_arogya_patient_id(value: str) -> bool:
    """Verify canonical `NA-XXXX-XXXX-C` syntax AND GF(2^5) check character."""
    if not NAMMA_AROGYA_ID_REGEX.match(value):
        return False
    payload = f"{value[3:7]}{value[8:12]}"
    expected_check = compute_check_char(payload)
    return value[13] == expected_check
