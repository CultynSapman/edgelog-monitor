"""Pushover end-to-end encryption (matches the Pushover apps' e2ee scheme).

Per https://pushover.net/api#e2ee, each encrypted field is:
  base64( IV(16) ‖ AES-256-CBC(PKCS7(gzip(plaintext))) ‖ HMAC-SHA256(IV ‖ ciphertext) )
using a 256-bit key (64-char hex) for both the cipher and the HMAC. The sender adds
``encrypted=1``; the Pushover client decrypts with the same key. Pushover's servers never
see plaintext.
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import hmac
import os

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.padding import PKCS7


def is_valid_key(key_hex: str | None) -> bool:
    key_hex = (key_hex or "").strip()
    if len(key_hex) != 64:
        return False
    try:
        bytes.fromhex(key_hex)
        return True
    except ValueError:
        return False


def encrypt_field(plaintext: str, key_hex: str) -> str:
    key = bytes.fromhex(key_hex.strip())                    # 32 bytes (AES-256 + HMAC key)
    compressed = gzip.compress(plaintext.encode("utf-8"), mtime=0)
    iv = os.urandom(16)
    padder = PKCS7(128).padder()
    padded = padder.update(compressed) + padder.finalize()
    enc = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
    ciphertext = enc.update(padded) + enc.finalize()
    mac = hmac.new(key, iv + ciphertext, hashlib.sha256).digest()
    return base64.b64encode(iv + ciphertext + mac).decode("ascii")


def decrypt_field(blob_b64: str, key_hex: str) -> str:
    """Inverse of encrypt_field — used only for round-trip self-tests."""
    key = bytes.fromhex(key_hex.strip())
    raw = base64.b64decode(blob_b64)
    iv, body, mac = raw[:16], raw[16:-32], raw[-32:]
    expected = hmac.new(key, iv + body, hashlib.sha256).digest()
    if not hmac.compare_digest(mac, expected):
        raise ValueError("HMAC mismatch")
    dec = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
    padded = dec.update(body) + dec.finalize()
    unpadder = PKCS7(128).unpadder()
    compressed = unpadder.update(padded) + unpadder.finalize()
    return gzip.decompress(compressed).decode("utf-8")
