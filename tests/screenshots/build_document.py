"""Builds tests/screenshots/organize-the-information.docx from digital.gov's public-domain
plain language guide. Needs python-docx: python3 build_document.py <output.docx>
"""
import sys
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.shared import Pt, RGBColor

out = sys.argv[1]
doc = Document()
normal = doc.styles["Normal"]
normal.font.name = "Calibri"
normal.font.size = Pt(11)
for name, size in (("Title", 26), ("Heading 1", 16), ("Heading 2", 13)):
    doc.styles[name].font.name = "Calibri"
    doc.styles[name].font.size = Pt(size)

doc.add_paragraph("Organize the information", style="Title")
meta = doc.add_paragraph("Plain Language Guide Series · Principles of plain language")
meta.runs[0].font.color.rgb = RGBColor(0x59, 0x5F, 0x69)

doc.add_heading("Guide them through the information", level=1)
doc.add_paragraph(
    "Think about what your audience knows about the situation or topic you’re writing about. "
    "Then, guide them through the information they need to know. To help you do this, try "
    "answering the following questions:"
)
for q in (
    "Who is my audience?",
    "What does my audience already know about the subject?",
    "What does my audience need to know?",
    "What questions will my audience have?",
    "What’s the best outcome for my agency? What do I need to say to get this outcome?",
    "What’s the best outcome for our audience? What do I need to say to get this outcome?",
):
    doc.add_paragraph(q, style="List Bullet")

doc.add_heading("Make it easy to follow", level=1)
doc.add_paragraph(
    "Organization is key. Start by stating your purpose and the bottom line. Lay things out in a logical order."
)
doc.add_paragraph("Put the most important information at the beginning.", style="List Bullet")
doc.add_paragraph("Include background information (when necessary) toward the end.", style="List Bullet")
doc.add_paragraph(
    "People read government websites and documents to get answers quickly. They want to know how to do "
    "something or what happens if they don’t do something. Organize your writing so it’s easy to follow along."
)
doc.add_paragraph(
    "For lengthy and complex documents, create a comprehensive table of contents or links to subheads. "
    "Your list should be a reliable roadmap that users can follow to quickly find what they need."
)

doc.add_heading("Process order", level=1)
doc.add_paragraph(
    "Writing information in the order in which things happen is best for process information. This is often "
    "common for regulations. For example, the process of applying for a government benefit program might look like this:"
)
for step in (
    "You fill out an application to get a benefit.",
    "You submit the application.",
    "The agency reviews the application.",
    "The agency makes a decision on the application.",
):
    doc.add_paragraph(step, style="List Number")
doc.add_paragraph(
    "Present the steps in chronological order, in the order your user and your agency will follow them. "
    "The table of contents below is organized in a logical sequence for a grant program."
)

table = doc.add_table(rows=1, cols=2)
table.style = "Light Grid Accent 1"
table.alignment = WD_TABLE_ALIGNMENT.CENTER
table.rows[0].cells[0].text = "Part 791: Gifted and Talented Students"
table.rows[0].cells[1].text = "Sections"
for subpart, sections in (
    ("Subpart A: How the Grant Program Works", "791.1 What is the program? · 791.2 Am I eligible for a grant?"),
    ("Subpart B: How to Apply for an Award", "791.10 Where do I get an application? · 791.13 When is my application due?"),
    ("Subpart C: How the Secretary Makes an Award", "791.20 How will my application be evaluated?"),
    ("Subpart D: Grantees’ Rights and Responsibilities", "791.30 Under what conditions may I use my award?"),
):
    row = table.add_row().cells
    row[0].text, row[1].text = subpart, sections

doc.add_heading("General first. Exceptions, conditions, and specialized information later.", level=1)
doc.add_paragraph(
    "Another useful approach puts general information first in a document or website. That way, the material "
    "that addresses most readers in most situations comes first. Later, you can address specialized information. "
    "This can be combined with other principles, like chronological organization, or be the primary organizing principle."
)
source = doc.add_paragraph(
    "Source: digital.gov Plain Language Guide Series, U.S. General Services Administration (public domain)."
)
source.runs[0].font.size = Pt(9)
source.runs[0].font.color.rgb = RGBColor(0x59, 0x5F, 0x69)

doc.core_properties.title = "Organize the information"
doc.core_properties.author = "digital.gov"
doc.save(out)
