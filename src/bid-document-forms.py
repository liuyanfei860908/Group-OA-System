"""Extract only visible Word paragraphs and table geometry, never relationships or executable fields."""
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
TOKEN = re.compile(r'{{([^{}<>\n]{1,60})}}')
NUMBER = re.compile(r'^([一二三四五六七八九十百]+[、．.]|[（(][一二三四五六七八九十百]+[）)]|[（(]\d+[）)]|\d+(?:[．.]\d+)+[、．.]?|\d+[、．.])\s*')
START = re.compile(r'^(?:第[一二三四五六七八九十百0-9]+[章篇部分]+)?(?:投标|响应|报价)文件(?:的)?格式(?:[（(].*[）)])?$')
KNOWN = re.compile(r'^(?:投标函(?:附录)?|.*授权委托书|法定代表人.*身份证明|.*报价表|.*偏差表|基本情况表|物资描述表|物资报价成本分析表)(?:[（(].*[）)])?$')
LABELS = {
    '投标人': '投标单位', '投标人名称': '投标单位', '投标单位名称': '投标单位',
    '包件号': '标包编号', '包件编号': '标包编号', '包号': '标包编号', '招标人名称': '招标人',
    '建设项目名称': '项目名称', '投标项目名称': '项目名称', '招标项目名称': '项目名称', '投标报价': '投标总价',
    '法定代表人姓名': '法定代表人', '代理人姓名': '委托代理人', '投标总报价': '投标总价',
    '大写': '金额大写', '小写': '投标总价'
}
for key in ('投标单位', '项目名称', '标包编号', '标包名称', '招标编号', '投标总价', '金额大写',
            '法定代表人', '委托代理人', '委托期限', '招标人', '投标日期', '物资类别/名称'):
    LABELS[key] = key


def paragraph(node):
    pieces = []
    for run in node.iter(W + 'r'):
        if run.find(W + 'rPr/' + W + 'vanish') is not None:
            continue
        for item in run:
            if item.tag == W + 't':
                pieces.append(item.text or '')
            elif item.tag in (W + 'tab', W + 'br'):
                pieces.append(' ')
    return ''.join(pieces)


def mark(text):
    # Prefer explicit fields. Never insert a person's name in a signature slot.
    text = re.sub(r'(本人|现委托|兹委托|委托)[ _＿]*[（(]姓名[）)]',
                  lambda m: m[1] + ('{{法定代表人}}' if m[1] == '本人' else '{{委托代理人}}'), text)
    text = re.sub(r'[ _＿]{0,120}[（(](招标人名称|(?:建设|投标|招标)?项目名称|投标人名称|招标编号|物资类别/名称|包件号)[）)]',
                  lambda m: '{{' + LABELS[m[1]] + '}}', text)
    text = re.sub(r'([（(]大写[）)])[ _＿]+', r'\1{{金额大写}}', text)
    text = re.sub(r'([¥￥])[ _＿]+(?=[）)])', r'\1{{投标总价}}', text)
    text = re.sub(r'含增值税[ _＿]+元', '含增值税{{增值税额}}元', text)
    text = re.sub(r'增值税税率(为?)[ _＿]+[%％]?', r'增值税税率\1{{增值税税率}}', text)
    text = re.sub(r'提供[ _＿]+[（(](?:物资|材料)名称及相关服务[）)]', '提供{{物资名称及相关服务}}', text)
    if re.fullmatch(r'[ _＿]*年[ _＿]+月[ _＿]+日\s*', text):
        return '{{投标日期}}'
    text = re.sub(r'投\s*标\s*人\s*(?=[:：])', '投标人', text)
    text = re.sub(r'(投标人[：:])[ _＿]*(?=[（(]盖)', r'\1{{投标单位}}　', text)

    text = re.sub(r'(投标人名称[（(]公章[）)][：:])[ _＿]*$', r'\1{{投标单位}}　', text)

    def label(match):
        key = LABELS[match[1]]
        if key in ('法定代表人', '委托代理人') and re.match(r'[（(]签', text[match.end():]):
            return match[0]
        return match[1] + match[2] + '{{' + key + '}}　'

    return re.sub(r'(' + '|'.join(LABELS) + r')([：:])(?:[ _＿]{2,}|[ _＿]*$)', label, text)


def cell(node):
    props = node.find(W + 'tcPr')
    cols, merge = 1, ''
    if props is not None:
        span = props.find(W + 'gridSpan')
        vertical = props.find(W + 'vMerge')
        if span is not None:
            cols = max(1, min(63, int(span.get(W + 'val', 1))))
        if vertical is not None:
            merge = 'restart' if vertical.get(W + 'val') == 'restart' else 'continue'
    value = '\n'.join(mark(paragraph(p)).strip() for p in node.findall(W + 'p')).strip()
    return [value, cols, merge]


def table(node):
    rows = [[cell(c) for c in row.findall(W + 'tc')] for row in node.findall(W + 'tr')]
    widths = [int(col.get(W + 'w', '0')) for col in node.findall(W + 'tblGrid/' + W + 'gridCol')]
    size = max(sum(c[1] for c in row) for row in rows)
    if not 1 <= size <= 63:
        raise ValueError('invalid table width')
    headers = [''] * size
    count = 0
    for index, row in enumerate(rows[:5]):
        formula = any(re.fullmatch(r'\d+\s*=.*', c[0]) for c in row)
        if index and not formula and not any(c[2] == 'continue' for c in row):
            break
        count += 1
        col = 0
        for value, span, _ in row:
            for j in range(col, col + span):
                if not formula:
                    headers[j] += re.sub(r'\s+', '', value)
            col += span
    for row in rows:
        for left, right in zip(row, row[1:]):
            label = re.sub(r'\s+', '', left[0]).rstrip('：:')
            if label in LABELS and not right[0] and not right[2]:
                right[0] = '{{' + LABELS[label] + '}}'
    return dict(rows=rows, widths=widths, headers=headers, count=count)


def extract(filename):
    with ZipFile(filename) as archive:
        if archive.getinfo('word/document.xml').file_size > 48 * 1024 * 1024:
            raise ValueError('document too large')
        xml = archive.read('word/document.xml')
        styles = {}
        if 'word/styles.xml' in archive.namelist() and archive.getinfo('word/styles.xml').file_size < 8 * 1024 * 1024:
            raw = archive.read('word/styles.xml')
            if b'<!DOCTYPE' not in raw.upper() and b'\0' not in raw:
                for style in ET.fromstring(raw).findall(W + 'style'):
                    name = style.find(W + 'name')
                    depth = style.find(W + 'pPr/' + W + 'outlineLvl')
                    value = depth.get(W + 'val', '') if depth is not None else ''
                    if name is not None:
                        styles[style.get(W + 'styleId')] = ('Heading' + str(int(value)+1) if re.fullmatch('[0-8]', value) else name.get(W + 'val', ''))
    if b'<!DOCTYPE' in xml.upper() or b'\0' in xml:
        raise ValueError('invalid xml')
    body = ET.fromstring(xml).find(W + 'body')
    parts = []
    start = 0
    toc = []
    def paragraphs():
        for node in body:
            if node.tag == W + 'sdt':
                yield from node.iter(W + 'p')
            else:
                yield node
    for item in paragraphs():
        if item.tag == W + 'tbl':
            parts.append((item, '', ''))
        elif item.tag == W + 'p':
            prop = item.find(W + 'pPr/' + W + 'pStyle')
            style = prop.get(W + 'val', '') if prop is not None else ''
            text = paragraph(item)
            depth = item.find(W + 'pPr/' + W + 'outlineLvl')
            value = depth.get(W + 'val', '') if depth is not None else ''
            style = ('Heading' + str(int(value)+1) if re.fullmatch('[0-8]', value) else styles.get(style, style))
            toc_style = re.fullmatch(r'(?:TOC|目录)\s*([1-9])', style, re.I)
            if toc_style:
                if start:
                    label = re.sub(r'(?:\s+|[.…·]{2,})[-—]?\d+[-—]?\s*$', '', text).strip()
                    if label:
                        toc.append(dict(text=label, level=int(toc_style[1])))
                continue
            if START.fullmatch(re.sub(r'\s+', '', text)):
                start = len(parts) + 1
                toc.clear()
            parts.append((item, text, style))
    headings = []
    root_level = None
    for index in range(start, len(parts)):
        _, text, style = parts[index]
        title = text.strip()
        if not title or len(title) > 160:
            continue
        if start and re.fullmatch(r'第[一二三四五六七八九十百\d]+章.*', title) and headings and not re.match(r'第.+章', parts[headings[0][0]][1]):
            parts = parts[:index]
            break
        m = NUMBER.match(title)
        number = m[1] if m else ''
        title = title[m.end():].strip() if m else title
        if not title or re.sub(r'\s+', '', title) in ('目录', '投标文件', '响应文件'):
            continue
        styled = re.fullmatch(r'(?:heading|标题)\s*([1-9])', style, re.I)
        known = KNOWN.fullmatch(re.sub(r'\s+', '', title))
        if (start and (styled or number and not re.search(r'[，。：；、;]', title))) or known:
            depth = 1 + len(re.findall(r'[.．]\d', number))
            if styled and root_level is None:
                root_level = int(styled[1])
            level = min(9, max(depth, int(styled[1])-root_level+1 if styled else 1,
                               2 if number.startswith(('（', '(')) else 1))
            headings.append((index, title, number, level, bool(styled)))
    # The format chapter often starts with a second, manually typed contents list.
    if start and any(h[4] and h[1] == '投标函' for h in headings):
        headings = [h for h in headings if h[4]]
    outline = [dict(text=parts[index][1].strip(), level=level)
               for index, title, number, level, styled in headings if start and styled]
    forms = []
    for i, (index, title, number, level, _) in enumerate(headings):
        end = headings[i + 1][0] if i + 1 < len(headings) else len(parts)
        blocks, headers = [], []
        for node, text, _ in parts[index + 1:end]:
            if node.tag == W + 'tbl':
                block = table(node)
                if not headers:
                    headers = block['headers']
            else:
                value = mark(text).strip()
                if '授权委托书' in title and re.fullmatch(r'身份证号码[：:][ _＿]*', value):
                    who = '委托代理人' if any('法定代表人身份证号' in b.get('text','') for b in blocks) else '法定代表人'
                    value = '身份证号码：{{' + who + '身份证号}}'
                if not value:
                    continue
                jc = node.find(W + 'pPr/' + W + 'jc')
                block = dict(text=value, align=jc.get(W + 'val') if jc is not None else '')
            blocks.append(block)
        if not blocks:
            continue
        data = json.dumps(dict(version=1, blocks=blocks), ensure_ascii=False, separators=(',', ':'))
        fields = list(dict.fromkeys(TOKEN.findall(data)))
        forms.append(dict(title=title, number=number, level=level, formXml=data, fields=fields, headers=headers))
    return dict(forms=forms, headings=outline, toc=toc)


Path('forms.json').write_text(json.dumps(extract(sys.argv[1]), ensure_ascii=False), encoding='utf8')
