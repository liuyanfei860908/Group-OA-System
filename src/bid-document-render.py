"""Build the editable bid with disk-backed, deduplicated evidence pages."""
from copy import deepcopy
from decimal import Decimal
from itertools import chain
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape, unescape, quoteattr
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'

def cache_page_numbers():
    # Only trust numeric field results from the paginated copy. Writer may drop
    # connectors or change drawings when reserializing an editable DOCX.
    pages = {}
    with ZipFile('out/edition.docx') as doc, doc.open('word/document.xml') as part:
        current = None
        for _, elem in ET.iterparse(part):
            if elem.tag == W+'instrText':
                ref = re.match(r'\s*PAGEREF\s+(bid[0-9]+)\b', elem.text or '', re.I)
                current = ref[1] if ref else None
            elif current and elem.tag == W+'t' and re.fullmatch(r'[0-9]+', elem.text or ''):
                pages[current] = elem.text
                current = None
            elif elem.tag == W+'p':
                current = None
            elem.clear()

    def replace(match):
        name = match[1].decode('ascii')
        if name not in pages:
            Path('problem.txt').write_text('目录页码校准失败，请重新排版。', encoding='utf8')
            sys.exit(5)
        return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                f'<w:r><w:instrText xml:space="preserve"> PAGEREF {name} </w:instrText></w:r>'
                f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
                f'<w:r><w:t>{pages[name]}</w:t></w:r>'
                f'<w:r><w:fldChar w:fldCharType="end"/></w:r>').encode()

    with ZipFile('edition.docx') as source, ZipFile('final.docx','w') as result:
        for info in source.infolist():
            if info.filename == 'word/document.xml':
                data = source.read(info)
                data = re.sub(rb'<w:fldSimple w:instr=" PAGEREF (bid[0-9]+) "><w:r><w:t> </w:t></w:r></w:fldSimple>', replace, data)
                result.writestr(info, data)
            else:
                with source.open(info) as src, result.open(info,'w') as dst:
                    shutil.copyfileobj(src, dst, 1024*1024)


if '--cache-pages' in sys.argv:
    cache_page_numbers()
    sys.exit(0)

if '--text' in sys.argv:
    # Read the actual post-pagination Word file, including all visible table cells.
    with ZipFile('final.docx') as doc, doc.open('word/document.xml') as part, \
            open('text.txt', 'w', encoding='utf8') as target:
        for _, elem in ET.iterparse(part):
            if elem.tag == W + 'p':
                value = ''.join(t.text or '' for t in elem.iter(W + 't')).strip()
                if value:
                    target.write(value + '\n')
                elem.clear()
            elif elem.tag in (W + 'tr', W + 'tbl'):
                elem.clear()
    sys.exit(0)

job = json.loads(Path('input.json').read_text(encoding='utf8'))
lot = job['lot']
fields = {'项目名称': lot.get('projectName'), '投标单位': lot.get('companyName') or lot.get('branchName'),
          '标包名称': lot.get('name'), '标包编号': lot.get('number'), '招标编号': lot.get('tenderNumber'),
          '招标人': lot.get('tenderer'), **job['fields']}
TOKEN = re.compile(r'{{([^{}<>\n]{1,60})}}')


def clean(text):
    return escape(re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]', '', str(text)))


def fill(text):
    def replace(match):
        value = fields.get(match[1].strip())
        return '________' if value in ('', None) else str(value)
    if job.get('editor'):
        return str(text if text is not None else '')
    return TOKEN.sub(replace, str(text if text is not None else ''))


def para(value, props='', style='', bookmark=0, font=''):
    if style:
        props = f'<w:pStyle w:val="{style}"/>' + props
    content = '</w:t><w:br/><w:t xml:space="preserve">'.join(clean(value).split('\n'))
    run = f'<w:r>{font}<w:t xml:space="preserve">{content}</w:t></w:r>'
    if bookmark:
        run = (f'<w:bookmarkStart w:id="{bookmark}" w:name="bid{bookmark}"/>{run}'
               f'<w:bookmarkEnd w:id="{bookmark}"/>')
    return f'<w:p><w:pPr>{props}</w:pPr>{run}</w:p>'


BORDERS = ''.join(f'<w:{side} w:val="single" w:sz="4" w:color="404040"/>'
                  for side in ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'])
CENTER = '<w:jc w:val="center"/>'
KEEP = '<w:keepNext/>'
BREAK = '<w:pageBreakBefore/>'
COMPACT = '<w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/>'


SHEET = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>'


def render_table(source, data, wide, compact=False):
    # Keep source merges, formula rows and column widths when imported columns agree.
    headers = (data or source)['headers']
    n = len(headers)
    if not 1 <= n <= 63:
        raise ValueError('invalid table size')
    normalized = lambda labels: [re.sub(r'\s+', '', h).replace('需求数量', '数量') for h in labels]
    if data and source and normalized(source['headers']) != normalized(headers):
        source = None
    if source:
        count, widths = source['count'], source['widths']
        rows = source['rows'][:count] if data else source['rows']
    else:
        count, widths = 1, []
        rows = [[[h, 1, ''] for h in headers]]
    if data:
        for row in data['rows']:
            if len(row) != n:
                raise ValueError('inconsistent table row')
            rows.append([[value, 1, ''] for value in row])
    if len(widths) != n or min(widths) <= 0:
        widths = [1] * n
    available = 14500 if wide else 9510
    widths = [round(w * available / sum(widths)) for w in widths]
    font_size = 16 if n >= 12 else 18 if n >= 8 or compact else 20
    grid = ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    result = [f'<w:tbl><w:tblPr><w:tblW w:w="{available}" w:type="dxa"/>'
              f'<w:tblBorders>{BORDERS}</w:tblBorders><w:tblLayout w:type="fixed"/>'
              f'<w:tblCellMar><w:left w:type="dxa" w:w="35"/><w:right w:type="dxa" w:w="35"/>'
              f'</w:tblCellMar></w:tblPr><w:tblGrid>{grid}</w:tblGrid>']
    for index, row in enumerate(rows):
        header = index < count
        result.append('<w:tr><w:trPr><w:cantSplit/>' + ('<w:tblHeader/>' if header else '') + '</w:trPr>')
        col = 0
        for value, span, merge in row:
            width = sum(widths[col:col + span])
            col += span
            props = f'<w:tcW w:type="dxa" w:w="{width}"/>'
            if span > 1:
                props += f'<w:gridSpan w:val="{int(span)}"/>'
            if merge in ('restart', 'continue'):
                props += f'<w:vMerge w:val="{merge}"/>'
            if header:
                props += '<w:shd w:fill="EDF1F5"/>'
            bold = '<w:b/>' if header else ''
            font = f'<w:rPr>{bold}<w:sz w:val="{font_size}"/></w:rPr>'
            cell_props = (SHEET if compact else COMPACT) + CENTER
            if job.get('format'):
                font = '<w:rPr><w:b/></w:rPr>' if header else ''
                cell_props = ''
            result.append(f'<w:tc><w:tcPr>{props}<w:vAlign w:val="center"/></w:tcPr>' +
                          para(fill(value), cell_props, font=font) + '</w:tc>')
        result.append('</w:tr>')
    return ''.join(result) + '</w:tbl>'


def form_blocks(form):
    data = json.loads(form['formXml'])
    if data['version'] != 1:
        raise ValueError('invalid form')
    return data['blocks']



COSTS = ['材料费', '人工费', '机械加工费', '水电费', '管理费', '利税', '运杂费']


def cost_sheets(blocks, table):
    """One vertical sheet per item. Do not infer the breakdown of any subtotal."""
    template = next((b for b in blocks if b.get('headers') ==
                     ['序号', '项目', '单位', '数量', '单价（元）', '金额', '备注/来源']), None)
    unit = next((h for h in table['headers'] if '单价' in h and '不含税' not in h), None)
    if not template or not unit or not table['rows'] or not all(key in table['headers'] for key in COSTS):
        return
    labels = [''.join(c[0] for c in row[:2]) for row in template['rows']]
    if not all(any(label.endswith(key + '小计') for label in labels) for key in COSTS):
        return
    for source in table['rows']:
        record = dict(zip(table['headers'], source))
        values = {key + '小计': record[key] for key in COSTS}
        for key, length in [('生产成本合计', 4), ('成本合计', 5), ('出厂单价', 6)]:
            parts = [record[k] for k in COSTS[:length]]
            if all(parts):
                values[key] = str(sum(Decimal(part) for part in parts))
        values['到站单价'] = record[unit]
        sheet = deepcopy(blocks)
        for block in sheet:
            if 'text' in block and '物资名称' in block['text'] and '规格型号' in block['text']:
                name = next((v for k, v in record.items() if k.endswith('名称')), '')
                block['text'] = '物资名称：' + name + '　规格型号：' + record.get('规格型号', '')
            if block.get('headers') == template['headers']:
                for label, row in zip(labels, block['rows']):
                    if len(row) < 3:
                        continue
                    for key, value in values.items():
                        if label.endswith(key):
                            row[-2][0] = value
                            break
                    if label.endswith('到站单价'):
                        row[-1][0] = record.get('备注/来源', '')
        yield sheet


def layout(chapter):
    if chapter.get('office') and not chapter.get('reason'):
        for group in chapter['office']:
            yield group['wide'], [office_fields(group['xml'])]
        return
    forms = chapter.get('forms') or ([chapter] if chapter.get('formXml') else [])
    tables = list(chapter.get('tables') or [])
    wide = False
    for i, form in enumerate(forms):
        previous_wide = wide
        original = form_blocks(form)
        title = form.get('title')
        cost = next((t for t in tables if title == t.get('title') == '物资报价成本分析表'), None)
        sheets = cost_sheets(original, cost) if cost else iter(())
        first = next(sheets, None)
        if first:
            tables.remove(cost)
        for n, blocks in enumerate(chain([first or original], sheets)):
            wide = any(len(b.get('headers', [])) >= 8 or len(b.get('rows', [])) > 25 for b in blocks)
            body = []
            if title and (title != chapter['title'] or n):
                label = f"{form.get('number', '')} {title}".strip()
                page_break = BREAK if n or (i and previous_wide == wide) else ''
                body.append(para(label, KEEP + page_break, 'Heading3'))
            for block in blocks:
                if 'text' in block:
                    align = block.get('align')
                    props = f'<w:jc w:val="{align}"/>' if align in ('center', 'left', 'right', 'both') else ''
                    if first and not job.get('format'):
                        body.append(para(fill(block['text']), SHEET + props, font='<w:rPr><w:sz w:val="18"/></w:rPr>'))
                    else:
                        body.append(para(fill(block['text']), props))
                else:
                    match = next((i for i, t in enumerate(tables)
                                  if (t.get('title') and t['title'] == title)
                                  or t['headers'] == block['headers']), None)
                    data = tables.pop(match) if match is not None else None
                    if data and (len(data['headers']) >= 8 or len(data['rows']) > 25):
                        wide = True
                    body.append(render_table(block, data, wide, bool(first)))
            yield wide, body
    if tables:
        wide = any(len(t['headers']) >= 8 or len(t['rows']) > 25 for t in tables)
    body = [para(fill(line)) for line in (chapter.get('body') or '').splitlines()]
    for table in tables:
        if table.get('title'):
            body.append(para(table['title'], KEEP + CENTER))
        body.append(render_table(None, table, wide))
    if body or not forms:
        yield wide, body


def section(wide):
    size = 'w:w="16838" w:h="11906" w:orient="landscape"' if wide else 'w:w="11906" w:h="16838"'
    return ('<w:sectPr><w:footerReference w:type="default" r:id="footer"/>'
            f'<w:pgSz {size}/><w:pgMar w:top="1190" w:right="1160" w:bottom="1190" w:left="1160" '
            'w:header="600" w:footer="600" w:gutter="0"/></w:sectPr>')


def toc_entry(title, number, level):
    return (f'<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9450"/></w:tabs>'
            f'<w:ind w:left="{(level-1)*360}"/></w:pPr><w:hyperlink w:anchor="bid{number}">'
            f'<w:r><w:t>{clean(title)}</w:t></w:r></w:hyperlink><w:r><w:tab/></w:r>'
            f'<w:fldSimple w:instr=" PAGEREF bid{number} "><w:r><w:t> </w:t></w:r></w:fldSimple></w:p>')

def proof_pages(source, remaining):
    from PIL import Image, ImageOps
    if source.suffix == '.pdf':
        info = subprocess.check_output(['pdfinfo', source], text=True, errors='replace', timeout=20)
        count = int(re.search(r'^Pages:\s+(\d+)$', info, re.M)[1])
        if count > remaining:
            sys.exit(3)
        if count < 1:
            sys.exit(4)
        for start in range(1, count + 1, 12):
            end = min(start + 11, count)
            subprocess.run(['pdftoppm', '-f', str(start), '-l', str(end), '-scale-to', '2100',
                            '-jpeg', '-jpegopt', 'quality=89', source, 'batch'], check=True, timeout=120)
            pages = sorted(Path('.').glob('batch-*.jpg'), key=lambda p: int(p.stem.split('-')[1]))
            if len(pages) != end - start + 1:
                sys.exit(4)
            for image in pages:
                with Image.open(image) as pic:
                    yield image, pic.size
    else:
        with Image.open(source, formats=['JPEG', 'PNG']) as original:
            if original.width * original.height > 75000000:
                sys.exit(4)
            pic = ImageOps.exif_transpose(original)
            pic.thumbnail((2500, 2500), Image.Resampling.LANCZOS)
            rgba = pic.convert('RGBA')
            canvas = Image.new('RGB', pic.size, 'white')
            canvas.paste(rgba, mask=rgba.getchannel('A'))
            page = Path('proof.jpg')
            canvas.save(page, quality=93)
            yield page, pic.size


def evidence_pages(doc):
    # Zip each batch immediately; retain only one relationship and dimensions per unique page.
    cache, by_chapter, rels = {}, {}, []
    count = size = 0
    for file in job['evidence']:
        source = Path(file['source'])
        if source not in cache:
            pages = []
            try:
                for image, dimensions in proof_pages(source, 3000 - count):
                    size += image.stat().st_size
                    if size > 600 * 1024 * 1024:
                        sys.exit(3)
                    key = f'page{len(rels)+1}'
                    doc.write(image, f'word/media/{key}.jpg', ZIP_STORED)
                    image.unlink()
                    rels.append(f'<Relationship Id="{key}" Type="http://schemas.openxmlformats.org/'
                                f'officeDocument/2006/relationships/image" Target="media/{key}.jpg"/>')
                    pages.append((key, dimensions))
            except (ValueError, OSError, subprocess.SubprocessError):
                sys.exit(4)
            cache[source] = pages
            source.unlink()
        count += len(cache[source])
        if count > 3000:
            sys.exit(3)
        by_chapter.setdefault(file['chapterId'], []).append((file['name'], cache[source]))
    return by_chapter, ''.join(rels)


def picture(key, dimensions, index):
    width, height = dimensions
    scale = min(5860000 / width, 7660000 / height)
    size = f'cx="{round(width*scale)}" cy="{round(height*scale)}"'
    return (f'<w:p><w:pPr>{COMPACT}{CENTER}</w:pPr><w:r><w:drawing><wp:inline>'
            f'<wp:extent {size}/><wp:docPr id="{index}" name="Proof {index}"/><a:graphic>'
            '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:pic><pic:nvPicPr><pic:cNvPr id="{index}" name="Proof {index}"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{key}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext {size}/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
            '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>')


def office_fields(xml):
    # Named Word content controls retain field identity when several chapters share a value.
    def split_run(match):
        props, content = match.groups()
        def run(text):
            return f'<w:r>{props or ""}<w:t xml:space="preserve">{text}</w:t></w:r>'
        parts = TOKEN.split(content)
        result = []
        for i, value in enumerate(parts):
            if i % 2 == 0:
                if value:
                    result.append(run(value))
                continue
            key = unescape(value).strip()
            text = fields.get(key) or ('【待填入' + key + '】' if job.get('editor') else '________')
            item = run(clean(text))
            if job.get('editor'):
                item = ('<w:sdt><w:sdtPr><w:tag w:val=' + quoteattr('oa:' + key)
                        + '/><w:lock w:val="sdtLocked"/><w:text/></w:sdtPr><w:sdtContent>'
                        + item + '</w:sdtContent></w:sdt>')
            result.append(item)
        return ''.join(result)
    return re.sub(r'<w:r>(<w:rPr>(?:(?!</w:rPr>).)*</w:rPr>)?<w:t(?: xml:space="preserve")?>([^<]*\{\{[^<]*)</w:t></w:r>', split_run, xml)


def word_styles(data):
    # Keep Normal free of first-line indents so captions, the TOC and cover stay aligned.
    root = ET.fromstring(data)
    ET.register_namespace('w', W[1:-1])
    for style_id, key in [('Normal', 'body'), ('Title', 'title'), ('Heading1', 'heading1'),
                          ('Heading2', 'heading2'), ('Heading3', 'heading3'),
                          ('BidBody', 'body'), ('BidCell', 'table')]:
        spec = job['format'][key]
        style = root.find(f"{W}style[@{W}styleId='{style_id}']")
        if style is None:
            style = ET.SubElement(root, W+'style', {W+'type':'paragraph', W+'styleId':style_id})
            ET.SubElement(style, W+'name', {W+'val':'标书正文' if key == 'body' else '标书表格'})
            ET.SubElement(style, W+'basedOn', {W+'val':'Normal'})
        for prop in list(style):
            if prop.tag == W+'rPr':
                style.remove(prop)
        p = style.find(W+'pPr')
        if p is None:
            p = ET.SubElement(style, W+'pPr')
        if style_id != 'Normal':
            for prop in list(p):
                if prop.tag in (W+'spacing', W+'jc'):
                    p.remove(prop)
            exact = spec['lineMode'] == 'exact'
            ET.SubElement(p, W+'spacing', {
                W+'before':str(round(spec['before']*20)), W+'after':str(round(spec['after']*20)),
                W+'line':str(round(spec['line']*(20 if exact else 240))), W+'lineRule':'exact' if exact else 'auto'})
            ET.SubElement(p, W+'ind', {W+'firstLine':str(round(spec['indent']*spec['size']*20)),
                                      W+'firstLineChars':str(round(spec['indent']*100))})
            ET.SubElement(p, W+'jc', {W+'val':spec['align']})
        r = ET.SubElement(style, W+'rPr')
        ET.SubElement(r, W+'rFonts', {W+k:spec['font'] for k in ('ascii','hAnsi','eastAsia','cs')})
        ET.SubElement(r, W+'b', {W+'val':'1' if style_id != 'Normal' and spec['bold'] else '0'})
        ET.SubElement(r, W+'sz', {W+'val':str(round(spec['size']*2))})
    return ET.tostring(root, encoding='utf-8', xml_declaration=True)


def styled_blocks(xml):
    # Previously saved chapters may have no paragraph style. Direct Word edits still win.
    if not job.get('format'):
        return xml

    def paragraph(match, style='BidBody'):
        part = match[0]
        if '<w:pStyle ' in part:
            return part
        ref = f'<w:pStyle w:val="{style}"/>'
        if '<w:pPr>' in part:
            return part.replace('<w:pPr>', '<w:pPr>'+ref, 1)
        props = '<w:pPr>'+ref+'</w:pPr>'
        if '<w:pPr />' in part:
            return part.replace('<w:pPr />', props, 1)
        return part.replace('<w:p>', '<w:p>'+props, 1)

    def block(match):
        if match[0].startswith('<w:tbl>'):
            return re.sub(r'<w:p>.*?</w:p>', lambda m: paragraph(m, 'BidCell'), match[0], flags=re.S)
        return paragraph(match)
    return re.sub(r'<w:tbl>.*?</w:tbl>|<w:p>.*?</w:p>', block, xml, flags=re.S)


def compose(evidence):
    if job['report']:
        return (para(job['title'], CENTER, 'Heading1') +
                ''.join(para(line) for line in job['chapters'][0]['body'].splitlines()) + section(False))
    body = [para(job['title'], style='Title')]
    for label in ['项目名称', '招标编号', '标包编号', '标包名称', '投标单位']:
        if fields.get(label):
            body.append(para(label + '　' + str(fields[label]), style='Subtitle'))
    body.append(para('投标人（盖章）　　　　　　　　　　　', '<w:spacing w:before="1700"/>' + CENTER))
    body.append(para('法定代表人或委托代理人（签字）　　　　　　　　　　　', CENTER))
    body.append(para(fields.get('投标日期') or '　　　　年　　　月　　　日', CENTER))
    if job.get('cover'):
        body = [office_fields(job['cover'])]
    elif job.get('editor'):
        for i, label in enumerate((k for k in ['项目名称', '招标编号', '标包编号', '标包名称', '投标单位'] if fields.get(k)), 1):
            body[i] = office_fields(para(label + '　{{' + label + '}}', style='Subtitle'))
        body[-1] = office_fields(para('{{投标日期}}', CENTER))
    body.append(para(job.get('directoryTitle') or '目　录', BREAK + CENTER, 'Heading1'))
    entries = []
    for index, chapter in enumerate(job['chapters'], 1):
        label = f"{chapter.get('number') or ''} {chapter['title']}".strip()
        level = min(9, max(1, int(chapter.get('level') or 1)))
        body.append(toc_entry(label, index, level))
        entries.append((chapter, label, index, level))
    wide = False
    image_index = 0

    def new_page(landscape):
        nonlocal wide
        if wide == landscape:
            return BREAK
        body.append(para('', '<w:spacing w:after="0" w:line="20" w:lineRule="exact"/>' + section(wide)))
        wide = landscape
        return ''

    previous_evidence = False
    for chapter, label, index, level in entries:
        for group, (horizontal, blocks) in enumerate(layout(chapter)):
            if group == 0:
                before = new_page(horizontal) if index == 1 or level == 1 or previous_evidence or horizontal != wide else ''
                outline = f'<w:outlineLvl w:val="{level-1}"/>'
                body.append(para(label, before + outline, f'Heading{min(3, level)}', index))
            elif horizontal != wide:
                new_page(horizontal)
            if job.get('editor') and not blocks:
                blocks = [para('')]
            for block in blocks:
                if job.get('editor') and not chapter.get('office'):
                    block = office_fields(block)
                body.append(styled_blocks(block))
        proofs = evidence.get(str(chapter.get('id')), [])
        previous_evidence = bool(proofs)
        for name, pages in proofs:
            for i, (key, dimensions) in enumerate(pages, 1):
                image_index += 1
                caption = f'{name[:48]}　（{i}/{len(pages)}）'
                body.append(para(caption, KEEP + new_page(False) + CENTER))
                body.append(picture(key, dimensions, image_index))
    return ''.join(body) + section(wide)


if '--read' in sys.argv:
    import runpy
    runpy.run_path(str(Path(__file__).with_name('bid-document-office.py')))['read_edits'](job, compose({}))
    sys.exit(0)


with ZipFile('base.docx') as base, ZipFile('edition.docx', 'w', ZIP_DEFLATED) as doc:
    evidence, relationships = evidence_pages(doc)
    for item in base.namelist():
        data = base.read(item)
        if item == 'word/styles.xml' and job.get('format'):
            data = word_styles(data)
        elif item == 'word/_rels/document.xml.rels':
            data = data.replace(b'</Relationships>', relationships.encode() + b'</Relationships>')
        elif item == 'word/document.xml':
            data = data.split(b'<w:body>')[0] + b'<w:body>' + compose(evidence).encode() + b'</w:body></w:document>'
        doc.writestr(item, data)
