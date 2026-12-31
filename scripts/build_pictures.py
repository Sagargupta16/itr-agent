#!/usr/bin/env python3
"""Draw the two animated pictures of the README, each as dark, light and phone files.

    python scripts/build_pictures.py

Every figure is read from the rule pack, the source or a test, or checked against them, so
the script stops when one of them changes. Both answers are real ones, given on 2026-12-31 by
itr-agent 0.8.0 from npm: `check_return` on the complete ITR-1 draft of
tests/check-return.test.ts with other income at 15,000 in its total and in every figure after
it, but still 25,000 in its rows, and `tax_summary` (new regime, ITR-1, salary 9,00,000,
filingDate 2026-07-15) on the Form 26AS of the booking-status test in tests/v02.test.ts. The
terminal lines are what Claude Code 2.1.358 printed on the same day, shortened.
"""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from itertools import pairwise
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "readme"

THEMES = {
    "dark": {
        "canvas": "#0b1012",
        "paper": "#12191d",
        "edge": "rgba(255,255,255,.13)",
        "bar": "rgba(255,255,255,.15)",
        "text": "#eef2f5",
        "dim": "#9ba8b2",
        "accent": "#60a5fa",
        "tint": "rgba(96,165,250,.14)",
        "done": "#4ade80",
        "bad": "#f87171",
    },
    "light": {
        "canvas": "#f4f6f8",
        "paper": "#ffffff",
        "edge": "rgba(11,16,18,.16)",
        "bar": "rgba(11,16,18,.13)",
        "text": "#10181d",
        "dim": "#56636d",
        "accent": "#2563eb",
        "tint": "rgba(37,99,235,.09)",
        "done": "#15803d",
        "bad": "#b91c1c",
    },
}

SANS = (
    "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif"
)
MONO = (
    "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace"
)

Box = tuple[float, float, float, float]


# ------------------------------------------------------------------------ one picture


def num(value: float) -> str:
    return f"{value:.4f}".rstrip("0").rstrip(".")


def wrap(text: str, width: int) -> list[str]:
    lines = [""]
    for word in text.split():
        if lines[-1] and len(lines[-1]) + 1 + len(word) > width:
            lines.append("")
        lines[-1] = f"{lines[-1]} {word}".strip()
    return lines


def say(x: float, y: float, text: str, kind: str = "", anchor: str = "") -> str:
    """One text. kind: m mono, b bold, d dim, a accent, and the size classes of write()."""
    label = f' class="{kind}"' if kind else ""
    place = f' text-anchor="{anchor}"' if anchor else ""
    return f'<text{label} x="{num(x)}" y="{num(y)}"{place}>{html.escape(text)}</text>'


def pair(
    x: float, y: float, kind: str, first: str, second: str, kinds: tuple[str, str]
) -> str:
    """Two texts in one line, the second right behind the first in every font."""
    return (
        f'<text class="{kind}" x="{num(x)}" y="{num(y)}">'
        f'<tspan class="{kinds[0]}">{html.escape(first)}</tspan>'
        f'<tspan class="{kinds[1]}" dx="7">{html.escape(second)}</tspan></text>'
    )


class Picture:
    """Opens on its finished state, clears it, and builds it again on one clock."""

    def __init__(
        self, ident: str, theme: str, phone: bool, clock: float, clear: float
    ) -> None:
        self.ident = ident
        self.color = THEMES[theme]
        self.phone = phone
        self.file = f"-{theme}{'-phone' if phone else ''}"
        self.width = 340 if phone else 880
        self.clock = clock
        self.clear = clear
        self.parts: list[str] = []

    def add(self, *parts: str) -> None:
        self.parts.extend(parts)

    def track(self, name: str, points: list[tuple], jump: bool = False) -> str:
        """One attribute over the whole loop. It holds a value or eases to the next one."""
        points = [*points, (self.clock, points[-1][1])]
        times = ";".join(num(at / self.clock) for at, _ in points)
        values = ";".join(
            " ".join(map(num, value)) if isinstance(value, tuple) else num(value)
            for _, value in points
        )
        mode = 'calcMode="discrete"'
        if not jump:
            eases = [
                "0 0 1 1" if a[1] == b[1] else ".3 .7 .2 1" for a, b in pairwise(points)
            ]
            mode = f'calcMode="spline" keySplines="{";".join(eases)}"'
        return (
            f'<animate attributeName="{name}" dur="{num(self.clock)}s" '
            f'repeatCount="indefinite" keyTimes="{times}" values="{values}" {mode}/>'
        )

    def enter(
        self, at: float, content: str, back: tuple[float, float] | None = None
    ) -> str:
        """There at rest, gone at the clear, in again at its beat. `back` dims it."""
        points = [
            (0, 1),
            (self.clear, 1),
            (self.clear + 0.3, 0),
            (at, 0),
            (at + 0.3, 1),
        ]
        if back:
            start, end = back
            points += [(start, 1), (start + 0.3, 0.4), (end, 0.4), (end + 0.3, 1)]
        return f'<g opacity="1">{self.track("opacity", points)}{content}</g>'

    def carry(
        self, leave: float, start: Box, place: Box, content: str, late: float = 0
    ) -> str:
        """Like enter, but it travels with the frame from one box to its own place."""
        gone, way = self.clear + 0.3, (start[0] - place[0], start[1] - place[1])
        shown = [
            (0, 1),
            (self.clear, 1),
            (gone, 0),
            (leave + late, 0),
            (leave + 0.3 + late, 1),
        ]
        moves = [(0, (0, 0)), (gone, (0, 0)), (gone + 0.01, way), (leave, way)]
        moves.append((leave + 0.6, (0, 0)))
        slide = self.track("transform", moves).replace(
            "<animate ", '<animateTransform type="translate" ', 1
        )
        return f'<g opacity="1">{self.track("opacity", shown)}{slide}{content}</g>'

    def typed(
        self, name: str, box: Box, beat: Box, count: int, content: str, stays: bool
    ) -> str:
        """Uncovers a line character by character. beat: start, end, gone, back."""
        x, y, width, height = box
        start, end, gone, back = beat
        steps = [
            (start + (end - start) * i / count, width * i / count)
            for i in range(1, count + 1)
        ]
        clip = [(0, width), (back, 0), *steps] if stays else [(0, 0), *steps, (gone, 0)]
        shown = [(0, 1), (gone, 1), (gone + 0.3, 0), (back, 0), (back + 0.02, 1)]
        fade = self.track("opacity", shown) if stays else ""
        ident = f"{self.ident}-{name}"
        return (
            f'<clipPath id="{ident}"><rect x="{num(x)}" y="{num(y)}" '
            f'width="{num(clip[0][1])}" height="{num(height)}">'
            f"{self.track('width', clip, jump=True)}</rect></clipPath>"
            f'<g clip-path="url(#{ident})"><g opacity="1">{fade}{content}</g></g>'
        )

    def frame(self, stops: list[tuple[float, Box]]) -> str:
        """The one blue frame: it fades in at the first stop and moves to the others."""
        rest, gone = stops[-1][1], self.clear + 0.3
        shown = stops[0][0]
        moves = self.track(
            "opacity",
            [(0, 1), (self.clear, 1), (gone, 0), (shown - 0.3, 0), (shown, 1)],
        )
        for i, name in enumerate(("x", "y", "width", "height")):
            points = [(0, rest[i]), (gone, rest[i]), (gone + 0.01, stops[0][1][i])]
            for (_, before), (at, box) in pairwise(stops):
                points += [(at - 0.6, before[i]), (at, box[i])]
            if len({value for _, value in points}) > 1:
                moves += self.track(name, points)
        return self.box(
            rest, 6, "tint", f'{self.color["accent"]}" stroke-width="1.5', moves
        )

    def box(
        self, box: Box, radius: float, fill: str, stroke: str = "", inside: str = ""
    ) -> str:
        x, y, width, height = map(num, box)
        return (
            f'<rect x="{x}" y="{y}" width="{width}" height="{height}" '
            f'rx="{num(radius)}" fill="{self.color[fill]}" '
            f'stroke="{stroke or self.color["edge"]}"'
            f"{f'>{inside}</rect>' if inside else '/>'}"
        )

    def line(
        self, path: str, color: str = "edge", width: float = 1, fill: str = "none"
    ) -> str:
        return (
            f'<path d="{path}" fill="{self.color.get(fill, fill)}" '
            f'stroke="{self.color[color]}" stroke-width="{width}" '
            'stroke-linecap="round" stroke-linejoin="round"/>'
        )

    def check(self, x: float, y: float) -> str:
        return self.line(f"M{num(x)} {num(y)}l3.6 3.8 7-8", "done", 2.2)

    def cross(self, x: float, y: float) -> str:
        return self.line(f"M{num(x + 1)} {num(y - 4)}l8 8m0-8l-8 8", "bad", 2.2)

    def sheet(self, box: Box) -> str:
        """A page with its corner turned down."""
        x, y, width, height = box
        edge = (
            f"M{num(x)} {num(y)}h{num(width - 14)}l14 14v{num(height - 14)}"
            f"h-{num(width)}z"
        )
        fold = f"M{num(x + width - 14)} {num(y)}v14h14"
        return self.line(edge, fill="paper") + self.line(fold)

    def bars(self, x: float, y: float, *widths: float, gap: float = 9) -> str:
        """Lines of text too small to read."""
        return "".join(
            f'<rect x="{num(x)}" y="{num(y + i * gap)}" width="{num(width)}" '
            f'height="3" rx="1.5" fill="{self.color["bar"]}"/>'
            for i, width in enumerate(widths)
        )

    def panel(self, box: Box, head: float, pad: float, title: str, where: str) -> str:
        """A paper card with a title on the left and its place on the right."""
        x, y, width, _ = box
        low = y + head / 2 + 5
        return (
            self.box(box, 10, "paper")
            + self.line(f"M{num(x)} {num(y + head + 0.5)}h{num(width)}")
            + say(x + pad, low, title, "t b")
            + say(x + width - pad, low, where, "s d", "end")
        )

    def write(
        self, name: str, height: float, title: str, about: str, sizes: dict
    ) -> None:
        """sizes: class name to font size in px. about: the whole story in words."""
        width, color, ident = self.width, self.color, self.ident
        size = "".join(f".{key}{{font-size:{value}px}}" for key, value in sizes.items())
        body = "\n".join(self.parts)
        text = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" '
            f'height="{num(height)}" viewBox="0 0 {width} {num(height)}" role="img" '
            f'aria-labelledby="{ident}-t {ident}-d">\n'
            f'<title id="{ident}-t">{html.escape(title)}</title>\n'
            f'<desc id="{ident}-d">{html.escape(about)}</desc>\n'
            f"<style>text{{font-family:{SANS};fill:{color['text']}}}"
            f".m{{font-family:{MONO}}}.d{{fill:{color['dim']}}}"
            f".a{{fill:{color['accent']}}}.b{{font-weight:600}}{size}</style>\n"
            f"{self.box((0.5, 0.5, width - 1, height - 1), 14, 'canvas')}\n"
            f"{body}\n</svg>\n"
        )
        OUT.mkdir(parents=True, exist_ok=True)
        path = OUT / f"{name}{self.file}.svg"
        path.write_bytes(text.encode("utf-8"))
        print(f"{path.name}: {len(text.encode('utf-8')) / 1024:.1f} KB")


# ---------------------------------------------------------------------------- install


@dataclass
class Install:
    """Left: what is typed, what it prints, what is there now. Right: one ask."""

    lines: list[tuple[str, str]]  # ("run", command), ("ok", output), ("out", output)
    lands: str  # what the list below the output is
    items: list[tuple[str, str]]  # name, a few words
    pick: int  # the item that the ask uses
    request: str
    chip: str  # what happens to the picked item: "skill loaded", "tool called"
    answer: list[tuple[str, str]]  # kind, text. kinds: "", b, d, m, ok, bad, gap
    prompt: str = "$"
    title: str = "Install once"
    where: str = "your terminal"
    then: str = "Then just ask"
    agent: str = "your agent"
    about: str = field(default="", kw_only=True)


def install(data: Install, theme: str, phone: bool, name: str = "install") -> None:
    if phone:
        x, y, width, ax, awidth, pad = 10, 10, 320, 10, 320, 14
        head, mono, small, row, field_h, space, line = 36, 11, 11, 20, 32, 12, 18
        sizes = {"t": 14, "s": 11, "c": 11, "n": 11, "r": 12.5, "k": 11}
    else:
        x, y, width, ax, awidth, pad = 20, 20, 412, 446, 414, 16
        head, mono, small, row, field_h, space, line = 40, 13, 12, 23, 34, 16, 21
        sizes = {"t": 15, "s": 12.5, "c": 13, "n": 12, "r": 13.5, "k": 12.5}
    char = 0.6 * mono
    columns = int((width - 2 * pad - 2 * char) / char)

    # The beats: every line of the terminal, the list, the ask, the answer.
    rows, at = [], 1.4
    for kind, text in data.lines:
        parts = wrap(text, columns)
        if kind == "run":
            took = min(max(len(text) / 30, 0.8), 2.2)
            rows.append((kind, parts, at, at + took))
            at += took + 0.35
        else:
            rows.append((kind, parts, at, at))
            at += 0.35
    listed, picked = at + 0.1, at + 1.2
    ask = picked + 0.4
    sent = ask + min(max(len(data.request) / 26, 0.8), 1.6) + 0.2
    chosen, answered = sent + 0.9, sent + 1.3
    pic = Picture(name[:2], theme, phone, round(answered + 4, 1), 0.9)

    # The terminal.
    ink, low = x + pad, y + head + (24 if phone else 29)
    under, last = [], (0.0, 0.0, 0.0, 0.0)
    for i, (kind, parts, start, end) in enumerate(rows):
        if kind == "run":
            if i:
                low += 6
            under.append(say(ink, low, data.prompt, "m c a"))
            total = sum(map(len, parts))
            for j, part in enumerate(parts):
                took = (end - start) * len(part) / total
                under.append(
                    pic.typed(
                        f"c{i}{j}",
                        (ink + 2 * char - 1, low - mono - 2, len(part) * char + 14, 20),
                        (start, start + took, 0.9, 1.25),
                        len(part),
                        say(ink + 2 * char, low, part, "m c b"),
                        stays=True,
                    )
                )
                start += took
                low += row
        else:
            mark = pic.check(ink, low - 0.34 * mono) if kind == "ok" else ""
            texts = "".join(
                say(ink + 2 * char + 3, low + j * (row - 3), part, "m c d")
                for j, part in enumerate(parts)
            )
            under.append(pic.enter(start, mark + texts))
            last = (
                ink - 6,
                low - mono - 3,
                width - 2 * pad + 12,
                (row - 3) * len(parts) + 5,
            )
            low += (row - 3) * len(parts) + 4
    top = low - 4

    # The answer.
    ay = 0.0 if phone else y
    left, right = ax + pad - 2, ax + awidth - pad + 2
    wide = min(len(data.request) * (6.3 if phone else 6.9) + 28, right - left)
    pitch = 24 if phone else 27
    list_h = 30 + pitch * len(data.items)
    note_h = sum(8 if kind == "gap" else line for kind, _ in data.answer) + 18
    end = top + list_h + 12
    if phone:
        ay = end + 10
    bubble: Box = (right - wide, ay + head + space, wide, field_h)
    chip: Box = (left, bubble[1] + field_h + space, 0, field_h - 5)
    note_y = chip[1] + chip[3] + space
    done = note_y + note_h + space + field_h + 12
    if not phone:
        end = done = max(end, done)
    field_y = done - 12 - field_h
    note_h = field_y - space - note_y
    list_h = end - 12 - top
    pitch = min((list_h - 34) / len(data.items), pitch + 8)

    pic.add(
        pic.panel((x, y, width, end - y), head, pad, data.title, data.where),
        pic.panel((ax, ay, awidth, done - ay), head, pad, data.then, data.agent),
    )
    shelf: Box = (ink - 6, top, width - 2 * pad + 12, list_h)
    names = max(len(item) for item, _ in data.items) * 0.6 * small + 14
    spots = [
        (ink - 1, top + 27 + pitch * i, width - 2 * pad + 2, pitch - 2)
        for i in range(len(data.items))
    ]
    chip_w = (len(data.items[data.pick][0]) * 0.6 + len(data.chip) * 0.52) * small + 48
    chip = (*chip[:2], min(chip_w, right - left), chip[3])
    stops = [(rows[-1][3] + 0.3, last), (picked, spots[data.pick]), (chosen, chip)]
    cards = pic.box(shelf, 8, "canvas") + say(ink + 6, top + 18, data.lands, "s d")
    words = "".join(
        say(ink + 8, spot[1] + pitch / 2 + 3, item, "m n b")
        + say(ink + 8 + names, spot[1] + pitch / 2 + 3, text, "s d")
        for spot, (item, text) in zip(spots, data.items)
    )
    pic.add(pic.enter(listed, cards), pic.frame(stops), *under)
    pic.add(pic.enter(listed, words))

    base = field_y + field_h / 2 + 4.6
    hint = [(0, 1), (ask - 0.02, 1), (ask, 0), (sent, 0), (sent + 0.3, 1)]
    icon_x, icon_y = chip[0] + 11, chip[1] + chip[3] / 2
    icon = f"M{num(icon_x)} {num(icon_y - 6.5)}h6l4 4v9h-10zm6 0v4h4"
    pic.add(
        pic.box((left, field_y, right - left, field_h), field_h / 2, "canvas"),
        f'<g opacity="1">{pic.track("opacity", hint)}'
        f"{say(left + 16, base, 'Ask for anything', 'r d')}</g>",
        pic.typed(
            "ask",
            (left + 12, field_y + 2, right - left - 24, field_h - 4),
            (ask, sent - 0.2, sent, 0),
            len(data.request),
            say(left + 16, base, data.request, "r"),
            stays=False,
        ),
        pic.enter(
            sent,
            pic.box(bubble, 12, "canvas")
            + say(
                bubble[0] + bubble[2] / 2,
                bubble[1] + field_h / 2 + 4.6,
                data.request,
                "r",
                "middle",
            ),
        ),
        pic.carry(
            chosen - 0.6,
            (ink + 8, spots[data.pick][1] + pitch / 2 + 3, 0, 0),
            (icon_x + 18, icon_y + 4.4, 0, 0),
            pic.line(icon, "accent", 1.3)
            + pair(
                icon_x + 18,
                icon_y + 4.4,
                "k",
                data.items[data.pick][0],
                data.chip,
                ("m b", "d"),
            ),
        ),
    )
    reply, low = pic.box((left, note_y, right - left, note_h), 8, "canvas"), note_y + 24
    for kind, text in data.answer:
        if kind == "gap":
            low += 8
            continue
        mark = {"ok": pic.check, "bad": pic.cross}.get(kind)
        if mark:
            reply += mark(left + 13, low - 4)
        look = {"b": "k b", "d": "k d", "m": "m n"}.get(kind, "k")
        reply += say(left + (31 if mark else 13), low, text, look)
        low += line
    pic.add(pic.enter(answered, reply))
    pic.write(
        name, done + (10 if phone else 20), f"{data.title}, then ask", data.about, sizes
    )


def draw(*pictures) -> None:
    """Every picture as dark, light, dark for phones and light for phones."""
    for theme in THEMES:
        for phone in (False, True):
            for picture in pictures:
                picture(theme, phone)


# ------------------------------------------------------------------------ this repo


def read(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


def has(name: str, *texts: str) -> None:
    body = " ".join(read(name).split())
    for text in texts:
        assert text in body, f"{name} no longer says: {text}"


def rupees(value: float) -> str:
    """12,34,567: the last three digits, then pairs."""
    digits = str(round(abs(value)))
    head, tail = digits[:-3], digits[-3:]
    while head:
        head, tail = head[:-2], f"{head[-2:]},{tail}"
    return f"-{tail}" if round(value) < 0 else tail


SERVER = read("src/server.ts")
TOOLS = re.findall(r'registerTool\(\s*"([a-z0-9_]+)"', SERVER)
PROMPTS = re.findall(r'registerPrompt\(\s*"([a-z0-9_]+)"', SERVER)

# One planted mistake: the total of other income says 15,000 and its rows add up to 25,000.
has("tests/server.test.ts", "rules: [52], inReturn: 15000, expected: 25000,")
has(
    "src/engine/check-return.ts",
    "Income from other sources is the sum of its rows",
    "The income tax portal's own validation at upload is final",
    "Not tax advice.",
)

INSTALL = Install(
    lines=[
        ("run", "claude mcp add itr-agent -- npx -y itr-agent"),
        (
            "out",
            "Added stdio MCP server itr-agent with command: npx -y itr-agent to local config",
        ),
        ("run", "claude mcp list"),
        ("ok", "itr-agent: npx -y itr-agent - Connected"),
    ],
    lands=f"{len(TOOLS)} tools and {len(PROMPTS)} prompts, for example",
    items=[
        ("recommend_itr_form", "which form to file"),
        ("compare_regimes", "new or old regime"),
        ("reconcile_documents", "do the papers agree"),
        ("tax_summary", "what you owe"),
        ("check_return", "is the draft right"),
    ],
    pick=4,
    agent="Claude Code",
    request="Check my draft return before I submit it",
    chip="tool called",
    answer=[
        ("b", "Not yet. One total is wrong:"),
        ("gap", ""),
        ("bad", "Income from other sources: Rs 15,000"),
        ("ok", "The sum of its rows: Rs 25,000"),
        ("gap", ""),
        ("d", "Rule 52 in the tax department's ITR-1 list."),
        ("d", "Not tax advice. The portal's check is final."),
    ],
    about="In a terminal, claude mcp add itr-agent -- npx -y itr-agent adds the server, and "
    f"claude mcp list shows it connected. It brings {len(TOOLS)} tools and {len(PROMPTS)} prompts. "
    "Then someone asks Claude Code to check a draft return before it is submitted. The tool "
    "check_return is called. The answer: not yet, one total is wrong. Income from other sources says "
    "Rs 15,000 and the sum of its rows is Rs 25,000, which is rule 52 in the tax department's ITR-1 "
    "list. Not tax advice, and the portal's own check is final.",
)
assert all(name in TOOLS for name, _ in INSTALL.items)

# The Form 26AS of one test: three quarters of TDS on a salary of 9 lakh, one of them final.
TEST = read("tests/v02.test.ts").split(
    "reads the booking status and excludes non-F rows"
)[1]
TEST = TEST.split("\n  });")[0]
SALARY = float(re.search(r'"1\^ACME LTD\^\w+\^([\d.]+)\^', TEST)[1])
ROWS = [
    (date, status, float(amount))
    for date, status, amount in re.findall(
        r'"\^\d\^192\^([\w-]+)\^([FUP])\^.*\^([\d.]+)"', TEST
    )
]
STATUS = {"F": "final", "U": "unmatched", "P": "provisional"}
has("src/parsers/form26as.ts", *(f"{key} = {word}" for key, word in STATUS.items()))
CREDIT = sum(amount for _, status, amount in ROWS if status == "F")
assert len(ROWS) == 3
assert f"creditableTdsDeposited).toBe({CREDIT:.0f})" in TEST

# The new regime of that year, worked out from the rule pack.
YEARS = sorted(path.stem[2:] for path in (ROOT / "data").glob("fy*.json"))
YEAR = re.search(r'DEFAULT_FY = "([\d-]+)"', read("src/engine/rulepack.ts"))[1]
PACK = json.loads(read(f"data/fy{YEAR}.json"))
RULES = PACK["newRegime"]
INCOME = SALARY - RULES["standardDeduction"]
SLAB_TAX, REACHED, below = 0.0, [], 0
for slab in RULES["slabs"]:
    if INCOME > below:
        SLAB_TAX += (min(INCOME, slab["upTo"] or INCOME) - below) * slab["rate"]
        REACHED.append(f"{slab['rate'] * 100:.0f}")
    below = slab["upTo"]
REBATE = RULES["rebate87A"]
assert INCOME <= REBATE["incomeThreshold"]
RELIEF = min(SLAB_TAX, REBATE["maxRebate"])
TAX = (SLAB_TAX - RELIEF) * (1 + PACK["cess"])
REFUND = CREDIT - TAX
assert (INCOME, SLAB_TAX, TAX, REFUND) == (825_000, 22_500, 0, 30_000)

# "No network call" is a promise of the source, so look for one.
for path in (ROOT / "src").rglob("*.ts"):
    found = re.search(
        r"\bfetch\(|node:(https?|net|tls|dgram)\b", path.read_text("utf-8")
    )
    assert not found, f"{path.name} opens the network: {found[0]}"


def how_it_works(theme: str, phone: bool) -> None:
    """Three sources fill one worksheet: the answer, the rules of the year, the Form 26AS."""
    pic = Picture("how", theme, phone, clock=14.4, clear=0.9)
    if phone:
        x, width, pad, row, total, line = 16, 308, 12, 24, 32, 19
        tops = {"zone": 8, "a": 60, "b": 118, "c": 232, "sheet": 328}
        heights = {"a": 50, "b": 106, "c": 88}
        sx, swidth, head = x, width, 32
        sizes = {"t": 14, "s": 11, "n": 11, "r": 12, "k": 12, "z": 13.5}
    else:
        x, width, pad, row, total, line = 36, 346, 14, 31, 40, 22
        tops = {"zone": 20, "a": 62, "b": 131, "c": 264, "sheet": 62}
        heights = {"a": 60, "b": 124, "c": 104}
        sx, swidth, head = 414, 430, 40
        sizes = {"t": 15, "s": 12.5, "n": 12.5, "r": 13.5, "k": 13.5, "z": 15}
    right, edge = x + width - pad, sx + swidth - pad
    color = pic.color

    # The ledger, line by line: label, amount, when it arrives, and whether it is a sum.
    ledger = [
        ("Salary", SALARY, 2.1, False),
        ("Standard deduction", -RULES["standardDeduction"], 3.6, False),
        ("Total income", INCOME, 4.3, True),
        ("Tax by slab", SLAB_TAX, 4.9, False),
        ("Rebate, s.87A", -RELIEF, 5.5, False),
        ("Tax, cess included", TAX, 6.2, True),
        ("TDS you can claim", -CREDIT, 9.0, False),
    ]
    first = tops["sheet"] + head
    end = first + row * len(ledger) + total + (6 if phone else 9)
    zone: Box = (tops["zone"], tops["zone"], pic.width - 2 * tops["zone"], 0)
    zone = (*zone[:3], end + (8 if phone else 16) - zone[1])
    gate_y = zone[1] + zone[3] + (28 if phone else 30)
    gate: Box = (zone[0], gate_y, zone[2], 66 if phone else 54)

    # What is always there: the places, the three sources, the labels of the ledger.
    pic.add(pic.box(zone, 12, "canvas"))
    low = zone[1] + (22 if phone else 28)
    pic.add(say(x, low, "On your computer", "t b"))
    if phone:
        pic.add(say(x, low + 17, "itr-agent makes no network call", "s d"))
    else:
        pic.add(say(edge + pad, low, "itr-agent makes no network call", "s d", "end"))
    cards = {key: (x, tops[key], width, heights[key]) for key in heights}
    pic.add(*(pic.box(box, 9, "paper") for box in cards.values()))
    pic.add(pic.box((sx, tops["sheet"], swidth, end - tops["sheet"]), 9, "paper"))
    result: Box = (sx + 6, first + row * len(ledger) + 3, swidth - 12, total)
    pic.add(
        pic.frame(
            [(1.7, cards["a"]), (3.2, cards["b"]), (7.4, cards["c"]), (10.2, result)]
        )
    )

    def title(key: str, number: str, text: str, where: str) -> float:
        base = tops[key] + (19 if phone else 24)
        pic.add(
            pair(x + pad, base, "k b", number, text, ("d", "")),
            say(right, base, where, "n d", "end"),
        )
        return base + line + (0 if phone else 2)

    low = title("a", "1", "Your answer", "in the chat")
    pic.add(say(x + pad, low, "Salary of 9 lakh, new regime, filed in July", "r"))
    assert SALARY == 900_000

    low = title("b", "2", "The rules of the year", f"fy{YEAR}.json")
    rules = [
        ("standardDeduction", rupees(RULES["standardDeduction"])),
        ("slabs", f"{', '.join(REACHED)}% apply"),
        ("rebate87A", f"up to {rupees(REBATE['maxRebate'])}"),
    ]
    source = {}
    for i, (name, value) in enumerate(rules):
        source[name] = low + i * line
        pic.add(
            say(x + pad, low + i * line, name, "n"),
            say(right, low + i * line, value, "n", "end"),
        )
    note = f"One file for each tax year: {', '.join(YEARS)}"
    pic.add(say(x + pad, low + 3 * line, note, "s d"))

    low = title("c", "3", "Your Form 26AS", "26as.txt")
    for i, (date, status, amount) in enumerate(ROWS):
        base, at = low + i * line, 7.8 + 0.35 * i
        good = status == "F"
        pic.add(
            say(x + pad, base, date, "n"),
            say(
                x + pad + (84 if phone else 104),
                base,
                f"{status} {STATUS[status]}",
                "n",
            ),
            say(right - 24, base, rupees(amount), "n", "end"),
            pic.enter(at, (pic.check if good else pic.cross)(right - 11, base - 4)),
        )
        if good:
            source["tds"] = base

    base = tops["sheet"] + head / 2 + 5
    pic.add(
        pic.line(f"M{sx} {num(first + 0.5)}h{swidth}"),
        say(sx + pad, base, "tax_summary", "m k b"),
        say(edge, base, "code does the math, not the model", "s d", "end"),
    )
    starts = {
        0: tops["a"] + (19 if phone else 24) + line,
        1: source["standardDeduction"],
        3: source["slabs"],
        4: source["rebate87A"],
        6: source["tds"],
    }
    for i, (label, amount, at, bold) in enumerate(ledger):
        base = first + row * i + row / 2 + 6
        look = "n b" if bold else "n"
        text = say(edge, base, rupees(amount), f"m {look}", "end")
        pic.add(say(sx + pad, base, label, "k b" if bold else "k"))
        # On a phone the sources stand above, and a number would cross the other rows.
        if i in starts and not phone:
            pic.add(pic.carry(at, (right, starts[i], 0, 0), (edge, base, 0, 0), text))
        else:
            pic.add(pic.enter(at, text))
        if bold:
            over = first + row * i + 2.5
            pic.add(pic.line(f"M{num(edge - 74)} {num(over)}h74"))
    base = result[1] + total / 2 + 5
    pic.add(
        say(sx + pad, base, "Refund", "z b"),
        pic.enter(9.9, say(edge, base, f"Rs {rupees(REFUND)}", "m z b", "end")),
    )

    # The one step outside: the person files.
    gx, gy, gwidth, gheight = gate
    pic.add(
        f'<rect x="{num(gx)}" y="{num(gy)}" width="{num(gwidth)}" height="{num(gheight)}" '
        f'rx="12" fill="none" stroke="{color["dim"]}" stroke-dasharray="4 5"/>'
    )
    middle = sx + swidth / 2
    top = zone[1] + zone[3] + 5
    arrow = f"M{num(middle)} {num(top)}V{num(gy - 6)}m-4.5 -5l4.5 5 4.5 -5"
    pic.add(pic.enter(10.9, pic.line(arrow, "dim", 1.6)))
    if phone:
        pic.add(
            say(x, gy + 22, "incometax.gov.in", "t b"),
            say(x, gy + 41, "You file there yourself. itr-agent never", "s d"),
            say(x, gy + 55, "signs in, pays or submits.", "s d"),
        )
    else:
        base = gy + gheight / 2 + 5
        pic.add(
            say(x, base, "incometax.gov.in", "t b"),
            say(
                edge + pad,
                base,
                "You file there yourself. itr-agent never signs in, pays or submits.",
                "r d",
                "end",
            ),
        )
    lost = ", ".join(
        f"{status} ({STATUS[status]})" for _, status, _ in ROWS if status != "F"
    )
    pic.write(
        "how-it-works",
        gy + gheight + tops["zone"],
        "Three sources, one worksheet, and you file",
        f"On your computer, itr-agent fills one worksheet, line by line. From your answer: salary "
        f"{rupees(SALARY)}. From data/fy{YEAR}.json, the rules of the year: standard deduction "
        f"{rupees(RULES['standardDeduction'])}, so total income is {rupees(INCOME)}; tax by slab "
        f"{rupees(SLAB_TAX)}, rebate under s.87A {rupees(RELIEF)}, so the tax is {rupees(TAX)}. From your "
        f"Form 26AS: three TDS rows of {rupees(ROWS[0][2])}, of which only the one with status F (final) "
        f"counts, not {lost}. The refund is Rs {rupees(REFUND)}. itr-agent makes no network call. "
        "You file on incometax.gov.in yourself.",
        sizes,
    )


def install_once(theme: str, phone: bool) -> None:
    install(INSTALL, theme, phone)


draw(install_once, how_it_works)
