"""给转换后的 docx 补 Word 原生目录域 + 打开时自动更新域。

html-to-docx 的 <nav class="doc-toc"> 需要手写 ol/ul 结构才渲染，本方案直接用
Word 的 TOC 域：打开文档时（或按 F9）由 Word 依据 Heading 1-3 生成目录。
"""
import sys

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt

DOCX = sys.argv[1] if len(sys.argv) > 1 else "升级方案-2026-11-28.docx"

doc = Document(DOCX)

# 1) 找到第一个 Heading 1
anchor = None
for p in doc.paragraphs:
    if p.style.name == "Heading 1":
        anchor = p
        break
if anchor is None:
    raise SystemExit("未找到 Heading 1，放弃插入目录")

# 2) 构造目录域段落
toc_p = doc.add_paragraph()          # 先追加到末尾，再移动到锚点前
toc_p.paragraph_format.space_after = Pt(8)
run = toc_p.add_run()

begin = OxmlElement("w:fldChar")
begin.set(qn("w:fldCharType"), "begin")
instr = OxmlElement("w:instrText")
instr.set(qn("xml:space"), "preserve")
instr.text = 'TOC \\o "1-2" \\h \\z \\u'
separate = OxmlElement("w:fldChar")
separate.set(qn("w:fldCharType"), "separate")
placeholder = OxmlElement("w:t")
placeholder.text = "右键选择「更新域」生成目录"
end = OxmlElement("w:fldChar")
end.set(qn("w:fldCharType"), "end")

for el in (begin, instr, separate, placeholder, end):
    run._r.append(el)

# 目录标题
title = doc.add_paragraph()
title.paragraph_format.space_before = Pt(0)
title.paragraph_format.space_after = Pt(4)
tr = title.add_run("目　录")
tr.bold = True
tr.font.size = Pt(13)
tr.font.name = "黑体"
tr._element.rPr.rFonts.set(qn("w:eastAsia"), "黑体")

# 移动到第一个 Heading 1 之前（标题在上、域在下）
anchor._p.addprevious(title._p)
anchor._p.addprevious(toc_p._p)

# 3) 打开文档时提示更新域
settings = doc.settings.element
if settings.find(qn("w:updateFields")) is None:
    uf = OxmlElement("w:updateFields")
    uf.set(qn("w:val"), "true")
    settings.append(uf)

doc.save(DOCX)
print("ok:", DOCX)
