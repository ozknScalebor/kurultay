"""Makes the office files, PDFs and pictures the tests of attached files read (test/unit/attachments-*.test.ts).

Run by hand when one has to change: python3 make.py (python-docx, openpyxl, xlsxwriter, python-pptx, reportlab, pypdf, Pillow
and LibreOffice). The files are committed: the tests need none of these programs.
"""
import copy, datetime, io, os, shutil, subprocess, sys, tempfile, zipfile
from docx import Document
from docx.enum.text import WD_BREAK
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Pt
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image as XImage
from openpyxl.styles import Alignment
from openpyxl.utils.datetime import CALENDAR_MAC_1904
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.util import Inches
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

here = os.path.dirname(os.path.abspath(__file__))
os.chdir(here)
FONT = next(p for p in ('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf') if os.path.exists(p))
pdfmetrics.registerFont(TTFont('T', FONT))


def png(text='73519', size=(320, 160), mode='RGB'):
    im = Image.new('RGB', size, 'white')
    ImageDraw.Draw(im).text((20, 60), text, fill='black')
    b = io.BytesIO()
    im.convert(mode).save(b, 'PNG')
    b.seek(0)
    return b


def rezip(path, change, add=None):
    """the same zip with parts changed: change(name, bytes) -> bytes"""
    with zipfile.ZipFile(path) as z:
        parts = [(i.filename, z.read(i)) for i in z.infolist()]
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for n, b in parts:
            z.writestr(n, change(n, b))
        for n, b in (add or {}).items():
            z.writestr(n, b)


def word():
    d = Document()
    d.sections[0].header.paragraphs[0].text = 'Gizli – şirket içi'
    d.add_heading('Ödeme Servisi Şartnamesi', 0)
    d.add_heading('Amaç', 1)
    p = d.add_paragraph('İğdır şubesi için ')
    p.add_run('günlük ödeme limiti').bold = True
    p.add_run(' 1.250,00 TL olacak.')
    d.add_paragraph('Birinci madde', style='List Bullet')
    d.add_paragraph('Alt madde', style='List Bullet 2')
    d.add_paragraph('İkinci madde', style='List Bullet')
    d.add_paragraph('Önce doğrula', style='List Number')
    d.add_paragraph('Sonra kaydet', style='List Number')
    t = d.add_table(rows=3, cols=3)
    for r, row in enumerate([['Alan', 'Tip', 'Not'], ['tutar', 'decimal', 'boş|olamaz'], ['para', 'string', 'TRY\nUSD']]):
        for c, v in enumerate(row):
            t.cell(r, c).text = v
    inner = t.cell(2, 0).add_table(rows=1, cols=2)
    inner.cell(0, 0).text = 'iç'
    inner.cell(0, 1).text = 'tablo'
    m = d.add_table(rows=2, cols=3)
    m.cell(0, 0).merge(m.cell(0, 1)).text = 'yatay birleşik'
    m.cell(0, 2).merge(m.cell(1, 2)).text = 'dikey birleşik'
    m.cell(1, 0).text = 'a'
    m.cell(1, 1).text = 'b'
    # a link
    rid = d.part.relate_to('https://example.com/spec', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', is_external=True)
    p = d.add_paragraph('Ayrıntı: ')
    p._p.append(parse_xml(f'<w:hyperlink {nsdecls("w", "r")} r:id="{rid}"><w:r><w:t>şartname sayfası</w:t></w:r></w:hyperlink>'))
    # tracked changes, a tab, a line break, a field
    p = d.add_paragraph()
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:t xml:space="preserve">Süre </w:t></w:r>'))
    p._p.append(parse_xml(f'<w:del {nsdecls("w")} w:id="90" w:author="A"><w:r><w:delText>30 gün</w:delText></w:r></w:del>'))
    p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="91" w:author="A"><w:r><w:t>45 gün</w:t></w:r></w:ins>'))
    p = d.add_paragraph('sol\tsağ')
    p.add_run().add_break(WD_BREAK.LINE)
    p.add_run('alt satır')
    for x in ('<w:fldChar w:fldCharType="begin"/>', '<w:instrText> PAGE </w:instrText>', '<w:fldChar w:fldCharType="separate"/>', '<w:t xml:space="preserve"> sayfa 3</w:t>', '<w:fldChar w:fldCharType="end"/>'):
        p._p.append(parse_xml(f'<w:r {nsdecls("w")}>{x}</w:r>'))
    # a picture with its description
    d.add_picture(png(), width=Inches(1))
    d.inline_shapes[0]._inline.docPr.set('descr', 'Akış şeması')
    # a footnote and a comment, written by hand
    p = d.add_paragraph('Tutar kuruşa yuvarlanır')
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:footnoteReference w:id="2"/></w:r>'))
    p = d.add_paragraph('Bu bölüm tartışmalı.')
    p._p.append(parse_xml(f'<w:r {nsdecls("w")}><w:commentReference w:id="7"/></w:r>'))
    d.save('word.docx')
    W = nsdecls('w')
    rel = '<Relationship Id="rIdF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/><Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    types = '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'

    def change(n, b):
        if n == 'word/_rels/document.xml.rels':
            return b.replace(b'</Relationships>', rel.encode() + b'</Relationships>')
        if n == '[Content_Types].xml':
            return b.replace(b'</Types>', types.encode() + b'</Types>')
        # as a Turkish Word names its styles
        if n == 'word/styles.xml':
            return b.replace(b'w:styleId="Heading1"', b'w:styleId="Balk1"')
        if n == 'word/document.xml':
            return b.replace(b'w:val="Heading1"', b'w:val="Balk1"')
        return b
    rezip('word.docx', change, {
        'word/footnotes.xml': f'<?xml version="1.0" encoding="UTF-8"?><w:footnotes {W}><w:footnote w:id="2"><w:p><w:r><w:t>TCMB kuralı, banker yuvarlaması</w:t></w:r></w:p></w:footnote></w:footnotes>',
        'word/comments.xml': f'<?xml version="1.0" encoding="UTF-8"?><w:comments {W}><w:comment w:id="7" w:author="Ayşe"><w:p><w:r><w:t>Hukuk bakmalı</w:t></w:r></w:p></w:comment></w:comments>',
    })
    # the same with macros (its content type says so)
    shutil.copy('word.docx', 'macro.docm')
    rezip('macro.docm', lambda n, b: b.replace(b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', b'application/vnd.ms-word.document.macroEnabled.main+xml') if n == '[Content_Types].xml' else b)
    # only a picture
    d = Document()
    d.add_picture(png(), width=Inches(1))
    d.save('only-picture.docx')


def excel():
    wb = Workbook()
    ws = wb.active
    ws.title = 'Satış'
    ws.append(['Şube', 'Tarih', 'Tutar', 'Oran', 'Onay', 'Saat'])
    ws.append(['İzmir', datetime.date(2026, 12, 25), 1250.5, 0.125, True, datetime.time(9, 30)])
    ws.append(['Iğdır', datetime.datetime(2026, 1, 2, 14, 5), 99, 1, False, datetime.time(23, 59, 59)])
    for c in ('C2', 'C3'):
        ws[c].number_format = '#,##0.00 [$₺-41F]'
    for c in ('D2', 'D3'):
        ws[c].number_format = '0.0%'
    ws['A5'] = 'Toplam'
    ws['C5'] = '=SUM(C2:C3)'
    ws['A7'] = 'iki\nsatır | boru'
    ws['A7'].alignment = Alignment(wrap_text=True)
    ws['B7'] = '=1/0'
    ws.merge_cells('A9:C9')
    ws['A9'] = 'Birleşik başlık'
    ws['C2'].comment = Comment('KDV dahil', 'Ayşe')
    ws2 = wb.create_sheet('Gizli')
    ws2['B2'] = 'gizli değer'
    ws2.sheet_state = 'hidden'
    wb.create_sheet('Boş')
    ws4 = wb.create_sheet('Resimli')
    ws4['A1'] = 'altta resim'
    ws4.add_image(XImage(png()), 'A3')
    wb.save('excel-no-values.xlsx')
    # 1904: the calendar of old Excel for Mac
    wb = Workbook()
    wb.epoch = CALENDAR_MAC_1904
    wb.active['A1'] = datetime.date(2026, 12, 25)
    wb.save('excel-1904.xlsx')


def powerpoint():
    p = Presentation()
    s = p.slides.add_slide(p.slide_layouts[1])
    s.shapes.title.text = 'Yol haritası'
    tf = s.placeholders[1].text_frame
    tf.text = 'Birinci çeyrek'
    q = tf.add_paragraph(); q.text = 'Ödeme servisi'; q.level = 1
    s.notes_slide.notes_text_frame.text = 'Burada bütçeyi söyle'
    s = p.slides.add_slide(p.slide_layouts[5])
    s.shapes.title.text = 'Tablo ve resim'
    t = s.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(4), Inches(1)).table
    for i, v in enumerate(['Şehir', 'Adet', 'Muğla', '7']):
        t.cell(i // 2, i % 2).text = v
    pic = s.shapes.add_picture(png(), Inches(1), Inches(4))
    pic._element.nvPicPr.cNvPr.set('descr', 'Ekran görüntüsü')
    g = s.shapes.add_group_shape()
    g.shapes.add_textbox(Inches(5), Inches(5), Inches(2), Inches(1)).text_frame.text = 'Grubun içinde'
    s = p.slides.add_slide(p.slide_layouts[5])
    s.shapes.title.text = 'Gizli slayt'
    s._element.set('show', '0')
    # the order of the slides is the presentation's, not the files'
    ids = p.slides._sldIdLst
    ids.insert(0, ids[2])
    p.save('slides.pptx')


def pdf():
    c = canvas.Canvas('three-pages.pdf', pagesize=A4)
    for n in range(1, 4):
        # the second page lies on its side
        c.setPageSize(landscape(A4) if n == 2 else A4)
        c.setFont('T', 12)
        c.drawString(72, 500, f'Sayfa {n}: İğdır ŞÇÖÜ ğüşıöç ödeme tutarı 1.250,00 TL')
        c.drawString(72, 480, 'İkinci satır')
        c.showPage()
    c.save()
    # two columns, written column by column as a word processor does
    c = canvas.Canvas('two-columns.pdf', pagesize=A4)
    c.setFont('T', 11)
    for i in range(3):
        c.drawString(60, 760 - i * 16, f'sol sütun {i + 1}')
    for i in range(3):
        c.drawString(320, 760 - i * 16, f'sağ sütun {i + 1}')
    c.save()
    # a scan: pictures, no text – and one with text on one page only
    im = Image.open(png('TARANDI', (600, 800)))
    from reportlab.lib.utils import ImageReader
    c = canvas.Canvas('scan.pdf', pagesize=A4)
    for _ in range(2):
        c.drawImage(ImageReader(im), 50, 100, 400, 600)
        c.showPage()
    c.save()
    c = canvas.Canvas('half-scan.pdf', pagesize=A4)
    c.setFont('T', 12)
    c.drawString(72, 760, 'yazılı sayfa')
    c.showPage()
    c.drawImage(ImageReader(im), 50, 100, 400, 600)
    c.showPage()
    c.save()
    c = canvas.Canvas('password.pdf', pagesize=A4, encrypt='parola')
    c.drawString(72, 760, 'gizli')
    c.save()
    c = canvas.Canvas('form.pdf', pagesize=A4)
    c.setFont('T', 12)
    c.drawString(72, 760, 'Başvuru formu')
    c.acroForm.textfield(name='sicil', value='48213', x=72, y=700, width=200, height=20)
    c.save()


def numbered():
    """chapters numbered in levels by their styles, a) b) i., a list that goes on after a paragraph, one that begins at 5"""
    d = Document()
    num = d.part.numbering_part.element
    def level(i, fmt, text, style=None, start=1):
        return f'<w:lvl w:ilvl="{i}"><w:start w:val="{start}"/><w:numFmt w:val="{fmt}"/>' + (f'<w:pStyle w:val="{style}"/>' if style else '') + f'<w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{720*(i+1)}" w:hanging="360"/></w:pPr></w:lvl>'
    def abstract(k, *levels):
        first = num.find(qn('w:num'))
        first.addprevious(parse_xml(f'<w:abstractNum {nsdecls("w")} w:abstractNumId="{k}"><w:multiLevelType w:val="multilevel"/>{"".join(levels)}</w:abstractNum>'))
    def use(n, k, start=None):
        num.append(parse_xml(f'<w:num {nsdecls("w")} w:numId="{n}"><w:abstractNumId w:val="{k}"/>' + (f'<w:lvlOverride w:ilvl="0"><w:startOverride w:val="{start}"/></w:lvlOverride>' if start else '') + '</w:num>'))
    abstract(90, level(0, 'decimal', '%1', 'Heading1'), level(1, 'decimal', '%1.%2', 'Heading2'), level(2, 'decimal', '%1.%2.%3', 'Heading3'))
    abstract(91, level(0, 'lowerLetter', '%1)'), level(1, 'lowerRoman', '%2.'))
    abstract(92, level(0, 'decimal', '%1.'))
    use(90, 90); use(91, 91); use(92, 92); use(93, 92, 5); use(94, 92)
    for i in (1, 2, 3):
        p = d.styles[f'Heading {i}'].element.get_or_add_pPr()
        p.insert(0, parse_xml(f'<w:numPr {nsdecls("w")}>' + (f'<w:ilvl w:val="{i-1}"/>' if i > 1 else '') + '<w:numId w:val="90"/></w:numPr>'))
    def item(text, n, lvl=0):
        p = d.add_paragraph(text)
        p._p.get_or_add_pPr().append(parse_xml(f'<w:numPr {nsdecls("w")}><w:ilvl w:val="{lvl}"/><w:numId w:val="{n}"/></w:numPr>'))
    d.sections[0].header.paragraphs[0].text = 'Gizli – yalnız ACME'
    d.sections[0].footer.paragraphs[0].text = 'Belge sürümü v3.2'
    d.add_heading('Genel', 1)
    d.add_paragraph('Bölüm 2.1.1, madde (b) geçerlidir.')
    d.add_heading('Ödeme', 1)
    d.add_heading('Limitler', 2)
    d.add_heading('Günlük limit', 3)
    item('birinci madde', 91); item('ikinci madde', 91); item('alt bir', 91, 1); item('alt iki', 91, 1); item('üçüncü madde', 91)
    d.add_heading('İadeler', 2)
    item('Adım A', 92); item('Adım B', 92)
    d.add_paragraph('Arada bir paragraf.')
    item('Adım C', 92); item('Adım D', 92)
    item('beşten başlar', 93); item('altıncı', 93)
    d.add_heading('Son', 1)
    d.save('numbered.docx')


def rich():
    """what an old Word file keeps in lists of its own: a box to tick, raised letters, signs, a text box, a table in a table"""
    d = Document()
    ns = nsdecls('w')
    run = lambda t, pr='': f'<w:r><w:rPr>{pr}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>'
    def para(xml):
        d.element.body.insert(len(d.element.body) - 1, parse_xml(f'<w:p {ns}>{xml}</w:p>'))
    d.sections[0].footer.paragraphs[0].text = 'Belge no: KRL-7'
    d.add_heading('Teslim formu', 1)
    para(run('Alan 25 m') + run('2', '<w:vertAlign w:val="superscript"/>') + run(', H') + run('2', '<w:vertAlign w:val="subscript"/>') + run('O, 10') + run('6', '<w:vertAlign w:val="superscript"/>') + run(' adet'))
    box = lambda name, on: (f'<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="{name}"/><w:enabled/><w:checkBox><w:sizeAuto/><w:default w:val="{on}"/></w:checkBox></w:ffData></w:fldChar></w:r>'
                            '<w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')
    para(box('kabul', 1) + run(' kabul edildi'))
    para(box('ret', 0) + run(' reddedildi'))
    para(run('Sonuç ') + '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>' + run(' tamam'))
    t = d.add_table(rows=3, cols=3)
    t.style = 'Table Grid'
    t.cell(0, 0).merge(t.cell(0, 1)).text = 'iki sütunluk başlık'
    t.cell(0, 2).text = 'üçüncü'
    for r in (1, 2):
        for c in range(3):
            t.cell(r, c).text = f's{r}{c + 1}'
    inner = t.cell(2, 1).add_table(rows=2, cols=2)
    for r in range(2):
        for c in range(2):
            inner.cell(r, c).text = f'iç{r + 1}{c + 1}'
    d.add_paragraph('tablodan sonra')
    para('<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape id="kutu" type="#_x0000_t202" style="position:absolute;margin-left:300pt;margin-top:0;width:150pt;height:40pt;z-index:1"><v:textbox><w:txbxContent>'
         f'<w:p>{run("KUTU: önce yedek alın")}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>' + run('kutunun yanındaki satır'))
    d.save('rich.docx')


def drawn():
    """an Excel sheet with a text box, a chart and a cell of two lines with Windows line ends"""
    import xlsxwriter
    b = xlsxwriter.Workbook('drawn.xlsx')
    w = b.add_worksheet('Özet')
    w.write_row(0, 0, ['Ay', 'Tutar'])
    w.write_row(1, 0, ['Ocak', 10])
    w.write_row(2, 0, ['bir\r\niki', 20])
    w.insert_textbox(5, 0, 'DİKKAT: ikinci çeyrek tahmindir\nkullanmayın')
    c = b.add_chart({'type': 'column'})
    c.add_series({'values': '=Özet!$B$2:$B$3'})
    w.insert_chart(5, 5, c)
    b.close()


def marked():
    """PDFs with what a reader wrote on them, a group of round buttons, and Japanese whose font is not in the file"""
    from pypdf import PdfReader, PdfWriter
    from pypdf.annotations import FreeText, Highlight, Text
    from pypdf.generic import ArrayObject, FloatObject, NameObject, TextStringObject
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    c.setFont('T', 12)
    c.drawString(72, 760, 'Ücret 10 TL.')
    c.showPage()
    c.showPage()
    c.save()
    w = PdfWriter(clone_from=PdfReader(b))
    note = Text(rect=(200, 750, 220, 770), text='10 TL yerine 25 TL olsun')
    note[NameObject('/T')] = TextStringObject('Ayşe')
    w.add_annotation(0, note)
    w.add_annotation(0, Highlight(rect=(72, 755, 150, 772), quad_points=ArrayObject([FloatObject(x) for x in (72, 772, 150, 772, 72, 755, 150, 755)])))
    w.add_annotation(0, FreeText(text='Onaylandı: Ali Veli', rect=(72, 600, 300, 630)))
    w.add_annotation(1, FreeText(text='bu sayfada yalnız bu var', rect=(72, 600, 300, 630)))
    w.write('marked.pdf')
    c = canvas.Canvas('radio.pdf', pagesize=A4)
    c.drawString(72, 760, 'Form')
    for i, v in enumerate(('bekar', 'evli', 'dul')):
        c.acroForm.radio(name='durum', value=v, selected=v == 'evli', x=72 + 40 * i, y=700)
    c.save()
    pdfmetrics.registerFont(UnicodeCIDFont('HeiseiMin-W3'))
    for name, more in (('japanese.pdf', False), ('half-japanese.pdf', True)):
        c = canvas.Canvas(name, pagesize=A4)
        if more:
            c.setFont('T', 12)
            c.drawString(72, 760, 'Payment spec')
        c.setFont('HeiseiMin-W3', 12)
        c.drawString(72, 700, '支払い仕様')
        c.save()


def pictures():
    Image.open(png()).save('photo.jpg', quality=80)
    Image.open(png()).save('photo.webp')
    a, b = Image.open(png('ONE')), Image.open(png('TWO'))
    a.save('moving.gif', save_all=True, append_images=[b], duration=300)
    Image.open(png()).save('old.bmp')
    Image.open(png()).save('scan.tiff')
    Image.open(png()).convert('CMYK').save('cmyk.jpg')
    Image.new('RGB', (1, 1), 'red').save('dot.png')
    with open('picture.png', 'wb') as f:
        f.write(png().read())
    # taken with the phone on its side: the picture lies, its EXIF says how to turn it
    im = Image.new('RGB', (200, 100), 'white')
    ImageDraw.Draw(im).rectangle([0, 0, 40, 100], fill='red')
    ex = Image.Exif()
    ex[0x0112] = 6
    ex[0x010F] = 'PhoneMaker'
    im.save('turned.jpg', exif=ex, quality=90)
    try:
        Image.open(png()).save('picture.avif')
    except Exception as e:
        print('no AVIF here:', e)


def office(src, to, out):
    with tempfile.TemporaryDirectory() as t:
        subprocess.run(['soffice', '--headless', f'-env:UserInstallation=file://{t}/p', '--convert-to', to, '--outdir', t, src], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        ext = to.split(':')[0]
        shutil.move(os.path.join(t, os.path.splitext(os.path.basename(src))[0] + '.' + ext), out)


word(); numbered(); rich(); excel(); drawn(); powerpoint(); pdf(); marked(); pictures()
if '--no-office' not in sys.argv:
    # LibreOffice: the same documents as another program writes them (with the values of the formulas)
    office('excel-no-values.xlsx', 'xlsx', 'excel.xlsx')
    office('excel.xlsx', 'ods', 'sheet.ods')
    office('word.docx', 'odt', 'text.odt')
    office('text.odt', 'docx', 'word-libreoffice.docx')
    office('numbered.docx', 'odt', 'numbered.odt')
    office('drawn.xlsx', 'ods', 'drawn.ods')
    office('slides.pptx', 'odp', 'slides.odp')
    office('word.docx', 'pdf', 'word.pdf')
    office('word.docx', 'doc', 'old.doc')
    office('excel.xlsx', 'xls', 'old.xls')
    office('slides.pptx', 'ppt', 'old.ppt')
    office('numbered.docx', 'doc', 'old-numbered.doc')
    office('rich.docx', 'doc', 'old-rich.doc')
    office('drawn.xlsx', 'xls', 'old-drawn.xls')
    office('excel-1904.xlsx', 'xls', 'old-1904.xls')
    office('word.docx', 'rtf', 'text.rtf')
    shutil.copy('excel.xlsx', 'macro.xlsm')
    rezip('macro.xlsm', lambda n, b: b.replace(b'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml', b'application/vnd.ms-excel.sheet.macroEnabled.main+xml') if n == '[Content_Types].xml' else b)
