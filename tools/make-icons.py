"""Generates the app icon (build/icon.ico, build/icon.png) and the neutral stub icon."""
import os, sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024  # draw big, downsample

def rounded(draw, box, r, fill):
    draw.rounded_rectangle(box, r, fill=fill)

def app_icon():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rounded(d, (40, 40, S - 40, S - 40), 220, (58, 75, 255, 255))
    def layer(fn):
        nonlocal img
        l = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        fn(ImageDraw.Draw(l))
        img = Image.alpha_composite(img, l)
    # funnel: the files converge ...
    layer(lambda g: g.polygon([(420, 262), (600, 400), (600, 624), (420, 762)], fill=(255, 255, 255, 46)))
    # three incoming strips (files)
    for a, y, w in ((110, 296, 300), (170, 512, 360), (235, 728, 300)):
        layer(lambda g, a=a, y=y, w=w: rounded(g, (450 - w, y - 34, 450, y + 34), 34, (255, 255, 255, a)))
    # ... into one block (the single exe)
    layer(lambda g: rounded(g, (560, 300, 834, 724), 70, (255, 176, 32, 255)))
    layer(lambda g: rounded(g, (622, 382, 772, 422), 20, (23, 32, 51, 210)))
    layer(lambda g: rounded(g, (622, 462, 722, 502), 20, (23, 32, 51, 120)))
    return img

def stub_icon():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rounded(d, (110, 170, S - 110, S - 170), 90, (98, 110, 140, 255))
    rounded(d, (110, 170, S - 110, 330), 90, (60, 70, 98, 255))
    d.rectangle((110, 250, S - 110, 330), fill=(60, 70, 98, 255))
    rounded(d, (170, 390, S - 170, S - 230), 40, (236, 240, 247, 255))
    for i, x in enumerate((190, 260, 330)):
        d.ellipse((x, 222, x + 46, 268), fill=(236, 240, 247, 200))
    return img

def save_ico(img, path, sizes=(16, 20, 24, 32, 40, 48, 64, 128, 256)):
    img.save(path, sizes=[(s, s) for s in sizes])

os.makedirs(os.path.join(ROOT, "build"), exist_ok=True)
a = app_icon()
save_ico(a, os.path.join(ROOT, "build", "icon.ico"))
a.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, "build", "icon.png"))
a.resize((128, 128), Image.LANCZOS).save(os.path.join(ROOT, "src", "renderer", "logo.png"))
save_ico(stub_icon(), os.path.join(ROOT, "stub", "stub.ico"))
print("icons ok")
