from __future__ import annotations

import re
from typing import Any

from .errors import MALFORMED, FormatError

JSON_MAX_DEPTH = 64
MAX_COUNTER = 2**53 - 1

_WHITESPACE = b" \t\n\r"
_DIGITS = b"0123456789"
_HEX4 = re.compile(rb"[0-9a-fA-F]{4}")
_SIMPLE_ESCAPES = {
    ord('"'): '"',
    ord("\\"): "\\",
    ord("/"): "/",
    ord("b"): "\b",
    ord("f"): "\f",
    ord("n"): "\n",
    ord("r"): "\r",
    ord("t"): "\t",
}


class JsonNumber:
    __slots__ = ("lexeme",)

    def __init__(self, lexeme: str) -> None:
        self.lexeme = lexeme


class _Absent:
    __slots__ = ()


ABSENT: Any = _Absent()


class JsonObject:
    __slots__ = ("names", "members", "raw")

    def __init__(self) -> None:
        self.names: list[str] = []
        self.members: dict[str, Any] = {}
        self.raw = b""

    def has(self, name: str) -> bool:
        return name in self.members

    def claim(self, name: str) -> Any:
        return self.members.get(name, ABSENT)


class _Invalid(Exception):
    pass


class _Parser:
    def __init__(self, text: bytes) -> None:
        self.text = text
        self.pos = 0

    def skip_whitespace(self) -> None:
        while self.pos < len(self.text) and self.text[self.pos] in _WHITESPACE:
            self.pos += 1

    def peek(self) -> int:
        return self.text[self.pos] if self.pos < len(self.text) else 0

    def literal(self, word: bytes) -> bool:
        if self.text.startswith(word, self.pos):
            self.pos += len(word)
            return True
        return False

    def value(self, depth: int) -> Any:
        self.skip_whitespace()
        marker = self.peek()
        if marker == ord("{"):
            return self.object(depth + 1)
        if marker == ord("["):
            return self.array(depth + 1)
        if marker == ord('"'):
            return self.string()
        if self.literal(b"true"):
            return True
        if self.literal(b"false"):
            return False
        if self.literal(b"null"):
            return None
        return self.number()

    def object(self, depth: int) -> JsonObject:
        if depth > JSON_MAX_DEPTH:
            raise _Invalid
        start = self.pos
        self.pos += 1
        result = JsonObject()
        self.skip_whitespace()
        if self.peek() == ord("}"):
            self.pos += 1
            result.raw = self.text[start : self.pos]
            return result
        while True:
            self.skip_whitespace()
            if self.peek() != ord('"'):
                raise _Invalid
            name = self.string()
            if name in result.members:
                raise _Invalid
            self.skip_whitespace()
            if self.peek() != ord(":"):
                raise _Invalid
            self.pos += 1
            member = self.value(depth)
            result.names.append(name)
            result.members[name] = member
            self.skip_whitespace()
            following = self.peek()
            self.pos += 1
            if following == ord("}"):
                result.raw = self.text[start : self.pos]
                return result
            if following != ord(","):
                raise _Invalid

    def array(self, depth: int) -> list[Any]:
        if depth > JSON_MAX_DEPTH:
            raise _Invalid
        self.pos += 1
        values: list[Any] = []
        self.skip_whitespace()
        if self.peek() == ord("]"):
            self.pos += 1
            return values
        while True:
            values.append(self.value(depth))
            self.skip_whitespace()
            following = self.peek()
            self.pos += 1
            if following == ord("]"):
                return values
            if following != ord(","):
                raise _Invalid

    def string(self) -> str:
        self.pos += 1
        pieces: list[str] = []
        run_start = self.pos
        while True:
            if self.pos >= len(self.text):
                raise _Invalid
            byte = self.text[self.pos]
            if byte == ord('"'):
                pieces.append(self.text[run_start : self.pos].decode("utf-8"))
                self.pos += 1
                return "".join(pieces)
            if byte < 0x20:
                raise _Invalid
            if byte != ord("\\"):
                self.pos += 1
                continue
            pieces.append(self.text[run_start : self.pos].decode("utf-8"))
            pieces.append(self.escape())
            run_start = self.pos

    def escape(self) -> str:
        if self.pos + 1 >= len(self.text):
            raise _Invalid
        marker = self.text[self.pos + 1]
        if marker != ord("u"):
            self.pos += 2
            if marker not in _SIMPLE_ESCAPES:
                raise _Invalid
            return _SIMPLE_ESCAPES[marker]
        unit = self.hex4(self.pos + 2)
        self.pos += 6
        if 0xDC00 <= unit <= 0xDFFF:
            raise _Invalid
        if unit < 0xD800 or unit > 0xDBFF:
            return chr(unit)
        if not self.text.startswith(b"\\u", self.pos):
            raise _Invalid
        low = self.hex4(self.pos + 2)
        if low < 0xDC00 or low > 0xDFFF:
            raise _Invalid
        self.pos += 6
        return chr(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00))

    def hex4(self, at: int) -> int:
        digits = self.text[at : at + 4]
        if not _HEX4.fullmatch(digits):
            raise _Invalid
        return int(digits, 16)

    def digits(self, start: int) -> int:
        while start < len(self.text) and self.text[start] in _DIGITS:
            start += 1
        return start

    def is_digit_at(self, at: int) -> bool:
        return at < len(self.text) and self.text[at] in _DIGITS

    def number(self) -> JsonNumber:
        end = self.pos
        if end < len(self.text) and self.text[end] == ord("-"):
            end += 1
        if end < len(self.text) and self.text[end] == ord("0"):
            end += 1
        elif end < len(self.text) and ord("1") <= self.text[end] <= ord("9"):
            end = self.digits(end + 1)
        else:
            raise _Invalid
        if end < len(self.text) and self.text[end] == ord(".") and self.is_digit_at(end + 1):
            end = self.digits(end + 1)
        if end < len(self.text) and self.text[end] in b"eE":
            exponent = end + 1
            if exponent < len(self.text) and self.text[exponent] in b"+-":
                exponent += 1
            if self.is_digit_at(exponent):
                end = self.digits(exponent)
        lexeme = self.text[self.pos : end].decode("ascii")
        self.pos = end
        return JsonNumber(lexeme)


def parse_json(data: bytes) -> Any:
    if data.startswith(b"\xef\xbb\xbf"):
        raise FormatError(MALFORMED)
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        raise FormatError(MALFORMED) from None
    parser = _Parser(data)
    try:
        value = parser.value(0)
    except _Invalid:
        raise FormatError(MALFORMED) from None
    parser.skip_whitespace()
    if parser.pos != len(data):
        raise FormatError(MALFORMED)
    return value


def parse_json_object(data: bytes) -> JsonObject:
    value = parse_json(data)
    if not isinstance(value, JsonObject):
        raise FormatError(MALFORMED)
    return value


def counter_of(value: Any) -> int | None:
    if not isinstance(value, JsonNumber):
        return None
    lexeme = value.lexeme
    if not 0 < len(lexeme) <= 16 or not lexeme.isascii() or not lexeme.isdigit():
        return None
    if lexeme[0] == "0" and len(lexeme) > 1:
        return None
    parsed = int(lexeme)
    return parsed if parsed <= MAX_COUNTER else None


def is_counter(value: object) -> bool:
    return type(value) is int and 0 <= value <= MAX_COUNTER
