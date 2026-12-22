"""Read edited body blocks only. Never import a package, links, fields or relationships."""
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile
import json
import re
import sys

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
ET.register_namespace('w', W[1:-1])
TAGS = set("""p pPr pStyle keepNext keepLines pageBreakBefore widowControl spacing ind jc
    tabs tab outlineLvl contextualSpacing r rPr rStyle rFonts b bCs i iCs u strike dstrike
    color sz szCs vertAlign highlight shd lang kern caps smallCaps t br cr noBreakHyphen
    tbl tblPr tblW tblStyle tblLayout tblBorders tblCellMar tblGrid gridCol tr trPr
    cantSplit tblHeader trHeight tc tcPr tcW gridSpan vMerge tcBorders vAlign
    top bottom left right insideH insideV start end pBdr between""".split())
ATTRS = set("""val w type sz color space fill before after line lineRule left right firstLine
    hanging pos leader ascii hAnsi eastAsia cs hint hRule themeColor""".split())


def fail(message):
    Path('problem.txt').write_text(message, encoding='utf8')
    sys.exit(5)


def text(node):
    return ''.join(t.text or '' for t in node.iter(W+'t'))


def clean_node(node, values, depth=0):
    if depth > 32:
        fail('文档嵌套层级过多。')
    if node.tag == W+'sdt':
        tag = node.find(W+'sdtPr/'+W+'tag')
        key = tag.get(W+'val', '') if tag is not None else ''
        if not key.startswith('oa:') or not re.fullmatch(r'[^{}<>\n]{1,60}', key[3:]):
            fail('请保留原表的关联字段。')
        values.append((key[3:], text(node).strip()))
        node = ET.Element(W+'r')
        ET.SubElement(node, W+'t').text = '{{'+key[3:]+'}}'
    if node.tag in (W+'bookmarkStart', W+'bookmarkEnd', W+'proofErr', W+'lastRenderedPageBreak'):
        return None
    if not node.tag.startswith(W) or node.tag[len(W):] not in TAGS:
        if node.tag == W+'numPr':
            fail('请将自动列表改为普通编号后保存。')
        fail('当前支持正文、文字格式和表格。图片请通过「证明与附件」添加，修订请先接受或拒绝。')
    attrs = {k:v for k,v in sorted(node.attrib.items()) if k.startswith(W) and k[len(W):] in ATTRS}
    result = ET.Element(node.tag, attrs)
    if node.tag == W+'t':
        result.text = node.text
        result.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    for child in node:
        item = clean_node(child, values, depth+1)
        if item is not None:
            result.append(item)
    return result


def parts(body, job):
    chapters = job['chapters']
    sections = [[] for _ in range(len(chapters)+1)]
    index = 0
    toc = False
    entries = []
    wide = False
    nodes = list(body)
    for n, node in enumerate(nodes):
        if node.tag == W+'sectPr':
            continue
        if node.find(W+'pPr/'+W+'sectPr') is not None:
            if text(node).strip():
                fail('请勿在分节符处添加正文。')
            wide = not wide
            continue
        bookmark = node.find(W+'bookmarkStart')
        name = bookmark.get(W+'name','') if bookmark is not None else ''
        if re.fullmatch(r'bid\d+',name):
            index += 1
            if index > len(chapters) or name != 'bid'+str(index):
                fail('章节顺序已改变，请在确认目录环节调整。')
            c = chapters[index-1]
            if text(node).strip() != ((c.get('number') or '')+' '+c['title']).strip():
                fail('请保留章节标题和编号，目录调整请返回「确认目录」。')
            continue
        if not index:
            if text(node) == (job.get('directoryTitle') or '目　录'):
                toc = True
                continue
            if toc:
                link = node.find(W+'hyperlink')
                if link is None:
                    fail('目录由系统生成，请在「确认目录」调整。')
                entries.append(text(link))
                continue
        if node.find('.//'+W+'drawing') is not None:
            if not n or not re.search(r'（\d+/\d+）$', text(nodes[n-1])):
                fail('图片请通过「证明与附件」添加。')
            continue
        if n+1 < len(nodes) and nodes[n+1].find('.//'+W+'drawing') is not None:
            continue
        if node.tag not in (W+'p', W+'tbl'):
            fail('请保留原有文档结构。')
        sections[index].append((wide, node))
    expected = [((c.get('number') or '')+' '+c['title']).strip() for c in chapters]
    if entries != expected:
        fail('请在「确认目录」调整目录和编号。')
    if not toc or index != len(chapters):
        fail('目录或章节书签已删除，请撤销标题修改后再保存。')
    return sections


def normal(blocks):
    groups, values, lines, paragraphs = [], [], [], []
    for wide, node in blocks:
        if not groups or groups[-1]['wide'] != wide:
            groups.append({'wide':wide, 'xml':[]})
        safe = clean_node(node,values)
        lines.extend(text(p) for p in safe.iter(W+'p'))
        if node.tag == W+'p':
            paragraphs.append(text(safe))
        groups[-1]['xml'].append(ET.tostring(safe,encoding='unicode').replace(' xmlns:w="'+W[1:-1]+'"','',1))
    for group in groups:
        group['xml']=''.join(group['xml'])
    return groups, values, '\n'.join(lines).strip(), '\n'.join(paragraphs).strip()


def read_edits(job, baseline):
    with ZipFile('edited.docx') as doc:
        part = doc.getinfo('word/document.xml')
        if part.file_size > 24*1024*1024:
            fail('工作稿正文过大，请精简表格或文字。')
        xml = doc.read(part).decode('utf8')
        if '<!' in xml or '\0' in xml or xml.count('<') > 900000:
            fail('文档内容超出安全处理范围。')
        body = ET.fromstring(xml).find(W+'body')
    original = parts(ET.fromstring('<w:body xmlns:w="'+W[1:-1]+'" xmlns:r="urn:r">'+baseline+'</w:body>'),job)
    edited = parts(body,job)
    updates = {}
    changes = []
    for i, (before, after) in enumerate(zip(original,edited)):
        base, fields, old_text, _ = normal(before)
        groups, values, body_text, paragraphs = normal(after)
        if [k for k,_ in fields] != [k for k,_ in values]:
            fail('关联字段被移除或调换，请撤销后直接填写字段。')
        for (key,old), (_,new) in zip(fields,values):
            if old == new:
                continue
            if key in updates and updates[key] != new:
                fail('同名字段填写不一致，请核对「'+key+'」。')
            updates[key] = new.replace('【待填入'+key+'】', '').strip()
        if base == groups:
            continue
        if not groups:
            fail('请至少保留一个可编辑段落。')
        if i:
            c=job['chapters'][i-1]
            if c.get('reason') or c.get('managedPrice'):
                if old_text != body_text:
                    fail('请在「报价明细」中修改联动报价，已排除章节请先恢复。')
                continue
            if len(body_text)>500000:
                fail('单章内容超过 50 万字。')
        changes.append({'index':i, 'groups':groups, 'text':body_text, 'prose':paragraphs})
    Path('changes.json').write_text(json.dumps({'changes':changes,'fields':updates},ensure_ascii=False),encoding='utf8')
