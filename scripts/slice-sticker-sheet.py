from pathlib import Path
from PIL import Image


SOURCE = Path("tmp/imagegen/dchat-sticker-sheet-v3-transparent.png")
OUTPUT = Path("public/stickers")
STICKERS = [
    "deal",
    "focus",
    "launch",
    "thinking",
    "coffee",
    "support",
    "done",
    "approved",
    "review",
    "blocked",
    "trophy",
    "weekend",
]


def main() -> None:
    source = Image.open(SOURCE).convert("RGBA")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    cell_width = source.width // 4
    cell_height = source.height // 3

    for index, sticker_id in enumerate(STICKERS):
        column = index % 4
        row = index // 4
        left = column * cell_width
        top = row * cell_height
        right = source.width if column == 3 else left + cell_width
        bottom = source.height if row == 2 else top + cell_height
        cell = source.crop((left, top, right, bottom))
        alpha_box = cell.getchannel("A").getbbox()
        if alpha_box is None:
            raise RuntimeError(f"Sticker {sticker_id} is empty.")

        subject = cell.crop(alpha_box)
        subject.thumbnail((448, 448), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
        x = (canvas.width - subject.width) // 2
        y = (canvas.height - subject.height) // 2
        canvas.alpha_composite(subject, (x, y))
        canvas.save(
            OUTPUT / f"{sticker_id}.png",
            format="PNG",
            optimize=True,
        )

    print(f"Wrote {len(STICKERS)} stickers to {OUTPUT}")


if __name__ == "__main__":
    main()
