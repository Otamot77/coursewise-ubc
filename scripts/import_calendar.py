"""Refresh the optional UBC Calendar metadata used by course reports."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import Request, urlopen
import gzip
import json
import re
import time

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'node_modules/.cache/coursewise-calendar-v1'
HOSTS = {'UBCV': 'vancouver', 'UBCO': 'okanagan'}
COURSE = re.compile(r'^([A-Z]{2,6})_([VO])\s+(\d{3}[A-Z]?)\s*\(([^)]+)\)\s*(.+)$')
LABEL = re.compile(r'\b(pre[- ]?requisites?|co[- ]?requisites?|equivalency|equivalents?|credit exclusions?)\s*:', re.I)


def clean(parts):
    return ' '.join(''.join(parts).split())


def fields(body):
    """Keep the Calendar's AND/OR groupings, exclusions and prose intact."""
    result = {}
    key = 'description'
    start = 0
    for match in LABEL.finditer(body):
        value = body[start:match.start()].strip()
        if value:
            result[key] = (result.get(key, '') + ' ' + value).strip()
        kind = match[1].lower()[:2]
        key = {'pr': 'prerequisites', 'co': 'corequisites', 'eq': 'equivalents',
               'cr': 'exclusions'}[kind]
        start = match.end()
    value = body[start:].strip()
    if value:
        result[key] = (result.get(key, '') + ' ' + value).strip()
    return result


class CalendarPage(HTMLParser):
    def __init__(self, campus, subject=None):
        super().__init__()
        self.campus = campus
        self.subject = subject
        self.links = set()
        self.headings = []
        self.heading = None
        self.active = None
        self.rows = {}
        self.body = []
        self.skip = False

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.skip = True
        if tag == 'a' and not self.subject:
            href = dict(attrs).get('href') or ''
            match = re.search(r'/course-descriptions/subject/([a-z]{2,6})' + self.campus[-1].lower() + r'/?$', href)
            if match:
                self.links.add(match[1].upper())
        if tag in ('h1', 'h2', 'h3', 'h4', 'footer'):
            self.finish()
            self.heading = [] if tag != 'footer' else None
        if tag in ('br', 'div', 'p'):
            self.body.append(' ')

    def handle_data(self, data):
        if self.skip:
            return
        if self.heading is not None:
            self.heading.append(data)
        elif self.active:
            self.body.append(data)

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.skip = False
        if tag in ('li', 'article', 'main'):
            self.finish()
        if tag in ('p', 'div'):
            self.body.append(' ')
        if tag in ('h1', 'h2', 'h3', 'h4') and self.heading is not None:
            title = clean(self.heading)
            self.heading = None
            if tag == 'h1':
                self.headings.append(title)
            match = COURSE.fullmatch(title)
            if match and match[1] == self.subject and match[2] == self.campus[-1]:
                self.active = match
                self.body = []

    def finish(self):
        if self.active:
            _, _, number, credits, title = self.active.groups()
            self.rows[number] = dict(title=title, credits=credits, **fields(clean(self.body)))
            self.active = None


def fetch(campus, subject=None):
    base = 'https://' + HOSTS[campus] + '.calendar.ubc.ca/course-descriptions/'
    url = base + ('subject/' + (subject + campus[-1]).lower() if subject else 'courses-subject')
    request = Request(url, headers={'User-Agent': 'Coursewise/1.0 (+https://github.com/Otamot77/coursewise-ubc)'})
    with urlopen(request, timeout=12) as response:
        page = CalendarPage(campus, subject)
        page.feed(response.read(3_000_000).decode('utf-8'))
        page.close()
        page.finish()
    if not subject:
        if not page.links:
            raise ValueError('No subject links found')
        return sorted(page.links)
    if not page.rows:
        raise ValueError('No matching course headings')
    unit = next((text for text in reversed(page.headings) if text), '')
    return dict(unit=unit, courses=page.rows, url=url,
                checked=datetime.now(timezone.utc).date().isoformat())


def load(campus, subject=None):
    file = CACHE / (campus + '-' + (subject or 'index') + '.json')
    previous = None
    if file.exists():
        previous = json.loads(file.read_text())
        if time.time() - file.stat().st_mtime < 7 * 86400:
            return previous
    try:
        result = fetch(campus, subject)
    except Exception as exc:
        print('Calendar:', campus, subject, str(exc)[:160], flush=True)
        return previous
    file.write_text(json.dumps(result))
    return result


def separate_notes(row):
    # Some subject pages append grading policy to the last requirement.
    for key in ('prerequisites', 'corequisites', 'equivalents'):
        value = row.get(key, '')
        start = re.search(r'\bThis course is (?:not )?eligible for Credit/D/Fail', value)
        if start:
            row['notes'] = value[start.start():]
            row[key] = value[:start.start()].strip()


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    output = ROOT / 'data/calendar'
    output.mkdir(parents=True, exist_ok=True)
    metadata = {}
    catalog = ROOT / 'data/catalog.json.gz'
    history = set()
    if catalog.is_file():
        with gzip.open(catalog, 'rt') as stream:
            history = {(c['campus'], c['subject'], c['course'])
                       for c in json.load(stream)['catalog']}
    for campus in HOSTS:
        subjects = load(campus)
        if not subjects:
            continue
        total = 0
        found = 0
        matches = 0
        with ThreadPoolExecutor(max_workers=3) as pool:
            for code, page in zip(subjects, pool.map(lambda s: load(campus, s), subjects)):
                if not page:
                    continue
                for row in page['courses'].values():
                    separate_notes(row)
                name = output / (campus + '-' + code + '.json.gz')
                name.write_bytes(gzip.compress(json.dumps(page).encode()))
                matches += sum((campus, code, num) in history for num in page['courses'])
                total += len(page['courses'])
                found += 1
        metadata[campus] = dict(courses=total, subjects=found, listed=len(subjects), matched=matches)
        print('Calendar:', campus, metadata[campus], flush=True)
    (output / 'summary.json').write_text(json.dumps(metadata))


if __name__ == '__main__':
    main()
