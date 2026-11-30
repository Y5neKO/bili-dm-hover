#!/usr/bin/env python3
# 生成插件图标: 深色圆角背景 + 弹幕条 + 放大镜(查询)
from PIL import Image, ImageDraw

S = 512
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 深色圆角背景(与 tooltip 同色系)
d.rounded_rectangle([0, 0, S, S], radius=int(S * 0.22), fill=(18, 18, 26, 255))

# 弹幕条: 两条胶囊(白色 + B站蓝)
d.rounded_rectangle([S * 0.14, S * 0.26, S * 0.86, S * 0.40],
                    radius=int(S * 0.07), fill=(255, 255, 255, 235))
d.rounded_rectangle([S * 0.14, S * 0.46, S * 0.62, S * 0.60],
                    radius=int(S * 0.07), fill=(0, 174, 236, 255))

# 放大镜: 圆环 + 手柄
cx, cy, r = S * 0.55, S * 0.68, S * 0.15
w = int(S * 0.05)
d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(255, 255, 255, 255), width=w)
d.line([cx + r * 0.70, cy + r * 0.70, cx + r * 1.45, cy + r * 1.45],
       fill=(255, 255, 255, 255), width=int(S * 0.055))

for size in (128, 48, 16):
    img.resize((size, size), Image.LANCZOS).save(f'icon{size}.png')

print('icons done')
