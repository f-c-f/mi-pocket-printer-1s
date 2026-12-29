# -*- coding: utf-8 -*-
"""打印预览。只在内存里处理照片，确定后返回刚预览的 JPEG。"""
import ctypes
import io
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox

from PIL import Image, ImageOps, ImageTk

SIZE = (1040, 1560)
LIMIT = 500 * 1024


def load_photo(path):
    with Image.open(path) as src:
        src.draft("RGB", (3120, 3120))
        image = ImageOps.exif_transpose(src)
        if "A" in image.getbands() or "transparency" in image.info:
            fg = image.convert("RGBA")
            image = Image.new("RGB", fg.size, "white")
            image.paste(fg, mask=fg.getchannel("A"))
        else:
            image = image.convert("RGB")
    if image.width > image.height:
        image = image.transpose(Image.Transpose.ROTATE_270)
    return image


def prepare(source, fill):
    if fill:
        page = ImageOps.fit(source, SIZE, Image.Resampling.LANCZOS)
    else:
        page = ImageOps.pad(source, SIZE, Image.Resampling.LANCZOS, color="white")
    for quality in (96, 94, 92, 90, 87, 84, 80, 75, 70, 64, 58, 50, 42, 34, 26, 20):
        buf = io.BytesIO()
        page.save(buf, "JPEG", quality=quality, optimize=True, progressive=False)
        if buf.tell() <= LIMIT:
            return buf.getvalue()
    raise ValueError("照片压缩后仍过大，请尝试另一张照片。")


def choose(path=None):
    ctypes.windll.user32.SetProcessDPIAware()
    root = tk.Tk()
    root.withdraw()
    try:
        if not path:
            path = filedialog.askopenfilename(
                parent=root,
                title="选择一张照片  ·  米家口袋打印机 1S",
                filetypes=[("照片", "*.jpg *.jpeg *.png *.bmp *.webp"), ("所有文件", "*.*")],
            )
        if not path:
            return None
        source = load_photo(Path(path))
        return preview(root, source)
    finally:
        root.destroy()


def preview(root, source):
    root.title("打印预览   ·   米家口袋打印机 1S")
    root.resizable(False, False)
    sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
    factor = min(1.65, max(1, root.winfo_fpixels("1i") / 96), (sw - 48) / 738, (sh - 120) / 526)

    def px(n):
        return max(1, round(n * factor))

    def font(size, weight="normal"):
        return ("Microsoft YaHei UI", -px(size), weight)

    ink, muted, accent = "#1b2937", "#526575", "#00685e"
    root.configure(bg="white")
    w, h = px(738), px(526)
    root.geometry(f"{w}x{h}+{(sw-w)//2}+{max(0,(sh-h)//2-20)}")
    mat = tk.Canvas(root, bg="#e7ebe9", highlightthickness=0)
    mat.place(x=0, y=0, width=px(390), height=h)
    mat.create_rectangle(px(44), px(38), px(352), px(498), fill="#cbd2cf", outline="")
    photo = mat.create_image(px(195), px(263), anchor="center")
    right = tk.Frame(root, bg="white")
    right.place(x=px(420), y=0, width=px(296), height=h)

    def label(text, y, size=14, color=muted, bold=False):
        item = tk.Label(
            right,
            text=text,
            bg="white",
            fg=color,
            anchor="w",
            font=font(size, "bold" if bold else "normal"),
            padx=0,
            pady=0,
        )
        item.place(x=0, y=px(y), width=px(292))
        return item

    label("米家口袋打印机 1S", 36, 14, accent, True)
    label("打印预览", 68, 29, ink, True)
    label("2 × 3 英寸相纸     ·     1 张", 121, 15)
    tk.Frame(right, bg="#e3e9e7").place(x=0, y=px(169), width=px(284), height=1)
    label("照片排版", 191, 15, ink, True)
    mode = tk.IntVar(root, value=0)
    note = label("", 290, 14)
    label("确认后请在终端查看打印进度。", 364, 14)
    cache = {}
    selected = None

    def update():
        fill = bool(mode.get())
        submit.configure(state="disabled")
        if fill not in cache:
            cache[fill] = prepare(source, fill)
        with Image.open(io.BytesIO(cache[fill])) as page:
            mat.photo = ImageTk.PhotoImage(
                page.resize((px(306), px(459)), Image.Resampling.LANCZOS), master=root
            )
        mat.itemconfigure(photo, image=mat.photo)
        note.configure(text="居中裁切，可能裁掉边缘内容。" if fill else "保留整张照片，空白处补白。")
        submit.configure(state="normal")

    def accept():
        nonlocal selected
        if submit["state"] != "normal":
            return
        if messagebox.askyesno(
            "确认打印",
            "将向 1S 发送预览中的照片，使用 1 张相纸。确定打印吗？",
            parent=root,
            default=messagebox.NO,
        ):
            selected = cache[bool(mode.get())]
            root.quit()

    for n, name in enumerate(("保留全图", "铺满相纸")):
        radio = tk.Radiobutton(
            right,
            text=name,
            value=n,
            variable=mode,
            command=update,
            font=font(15, "bold"),
            bg="#f0f4f2",
            fg=ink,
            selectcolor="#cce9df",
            activebackground="#d9eee6",
            activeforeground=accent,
            bd=0,
            relief="flat",
            offrelief="flat",
            indicatoron=False,
            cursor="hand2",
        )
        radio.place(x=px(146 * n) if n else 0, y=px(226), width=px(138), height=px(46))

    def button(text, x, width, action, bg, fg, hover):
        widget = tk.Button(
            right,
            text=text,
            font=font(16, "bold"),
            bg=bg,
            fg=fg,
            command=action,
            activebackground=hover,
            activeforeground=fg,
            cursor="hand2",
            bd=0,
            relief="flat",
        )
        widget.place(x=px(x) if x else 0, y=px(414), width=px(width), height=px(54))
        return widget

    button("取消", 0, 86, root.quit, "#edf1f0", ink, "#dbe3e1")
    submit = button("打印 1 张", 98, 186, accept, accent, "white", "#004d45")
    root.protocol("WM_DELETE_WINDOW", root.quit)
    root.bind("<Escape>", lambda event: root.quit())
    update()
    root.deiconify()
    root.mainloop()
    return selected
