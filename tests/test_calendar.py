import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from import_calendar import CalendarPage, separate_notes


class CalendarTests(unittest.TestCase):
    def test_grading_policy_is_not_a_requirement(self):
        row = {'prerequisites': 'ABC 123. This course is not eligible for Credit/D/Fail grading.'}
        separate_notes(row)
        self.assertEqual(row['prerequisites'], 'ABC 123.')
        self.assertIn('Credit/D/Fail', row['notes'])

    def test_subject_links_are_campus_specific(self):
        page = CalendarPage('UBCO')
        page.feed('<a href="/course-descriptions/subject/cosco">COSC_O</a>'
                  '<a href="/course-descriptions/subject/cpscv">CPSC_V</a>')
        self.assertEqual(page.links, {'COSC'})

    def test_exact_match_and_rules(self):
        page = CalendarPage('UBCV', 'TEST')
        page.feed('''<h1>Studies, Faculty of Arts</h1>
            <li><h3>TEST_V 210A (3-6) Design &amp; Research</h3>
            <p>Restricted to majors. <b>Prerequisite:</b> Either (a) ABC 100
            or (b) DEF 101 and XYZ 123.<br>Co-requisite: ABC 200.
            Equivalency: STUD 201.</p></li>
            <li><h3>TEST_O 210 (4) Other campus</h3>Other description</li>
            <li><h3>TEST_V 220 (0) Seminar</h3>By permission only.</li>
            <footer>Unrelated links</footer>''')
        self.assertEqual(set(page.rows), {'210A', '220'})
        row = page.rows['210A']
        self.assertEqual(row['credits'], '3-6')
        self.assertEqual(row['title'], 'Design & Research')
        self.assertEqual(row['description'], 'Restricted to majors.')
        self.assertEqual(row['prerequisites'], 'Either (a) ABC 100 or (b) DEF 101 and XYZ 123.')
        self.assertEqual(row['corequisites'], 'ABC 200.')
        self.assertEqual(row['equivalents'], 'STUD 201.')
        self.assertEqual(page.rows['220'], dict(title='Seminar', credits='0', description='By permission only.'))
