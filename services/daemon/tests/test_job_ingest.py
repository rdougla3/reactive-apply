import datetime as dt
import json
import io
import pathlib
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import job_ingest as jobs
from hmac_client import WorkerSyncClient


class JobIngestTests(unittest.TestCase):
    def test_html_cleaning_and_bounded_plain_text(self):
        self.assertEqual(jobs.plain_text('<p>Hello &amp; welcome</p><script>secret()</script><ul><li>Build things</li></ul>'), 'Hello & welcome\n\n• Build things')
        self.assertEqual(len(jobs.plain_text('x' * 50000)), 32000)

    def test_salary_periods_currency_and_unknown_values(self):
        self.assertEqual(jobs.annual_salary(50, 60, 'usd', 'hourly'), (104000, 124800, 'USD'))
        self.assertEqual(jobs.annual_salary(5000, 6000, 'EUR', 'MONTH'), (60000, 72000, 'EUR'))
        self.assertEqual(jobs.annual_salary(5, 10, 'USD', 'unknown'), (None, None, None))
        self.assertEqual(jobs.annual_salary(float('nan'), float('inf'), 'USD', 'year'), (None, None, 'USD'))
        self.assertEqual(jobs.annual_salary(100, 50, 'USD', 'year'), (None, None, None))

    def test_greenhouse_normalizes_html_and_board_namespaced_ids(self):
        data = {'jobs': [{'id': 1, 'title': 'Senior engineer', 'absolute_url': 'https://example.test/jobs/1?utm_source=board', 'location': {'name': 'Remote - US'}, 'content': '<p>Build</p>', 'updated_at': '2026-01-01T00:00:00Z'}]}
        job = jobs.parse_greenhouse(data, 'sample')[0]
        self.assertEqual(job['externalKey'], 'greenhouse:sample:1')
        self.assertEqual(job['applyUrl'], 'https://example.test/jobs/1')
        self.assertEqual(job['description'], 'Build')
        self.assertEqual(job['experienceLevel'], 'senior')
        self.assertTrue(job['isRemote'])

    def test_lever_keeps_lists_and_annualizes_salary(self):
        job = jobs.parse_lever([{'id': 'a', 'text': 'Junior engineer', 'hostedUrl': 'https://example.test/jobs/a', 'workplaceType': 'remote', 'lists': [{'text': 'Requirements', 'content': '<li>Python</li>'}], 'salaryRange': {'currency': 'USD', 'min': 50, 'max': 70, 'interval': 'hour'}}], 'sample')[0]
        self.assertIn('Python', job['description'])
        self.assertEqual(job['salaryMin'], 104000)
        self.assertEqual(job['experienceLevel'], 'entry')

    def test_ashby_ignores_unlisted_and_equity_compensation(self):
        data = {'jobs': [{'id': 'hidden', 'isListed': False, 'title': 'Hidden', 'jobUrl': 'https://example.test/hidden'}, {'id': 'a', 'title': 'Staff engineer', 'jobUrl': 'https://example.test/a', 'isRemote': True, 'compensation': {'summaryComponents': [{'compensationType': 'EquityPercentage', 'minValue': 1}, {'compensationType': 'Salary', 'minValue': 100000, 'maxValue': 150000, 'currencyCode': 'USD', 'interval': 'YEAR'}]}}]}
        results = jobs.parse_ashby(data, 'sample')
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]['salaryMax'], 150000)

    def test_remotive_preserves_unknown_pay_and_geographic_restriction(self):
        job = jobs.parse_remotive({'jobs': [{'id': 1, 'title': 'Engineer', 'company_name': 'Sample', 'url': 'https://remotive.com/jobs/1', 'candidate_required_location': 'USA Only', 'salary': '$50/hour'}]})[0]
        self.assertEqual(job['location'], 'USA Only')
        self.assertTrue(job['isRemote'])
        self.assertIsNone(job['salaryMin'])

    def test_normalization_rejects_bad_links_and_deduplicates_sources(self):
        self.assertIsNone(jobs.normalize('lever', 'sample', {'title': 'Engineer', 'url': 'javascript:alert(1)'}))
        first = jobs.normalize('lever', 'sample', {'title': 'Engineer', 'company': 'Sample', 'url': 'https://example.test/job?utm_source=lever'})
        second = jobs.normalize('indeed', '', {'title': 'Engineer', 'company': 'sample', 'url': 'https://example.test/job'})
        self.assertEqual(len(jobs.deduplicate([first, first, second])), 1)

    def test_jobspy_absence_is_clean_and_optional_adapter_calls_all_sources(self):
        with patch.object(jobs.importlib.util, 'find_spec', return_value=None):
            self.assertEqual(jobs.fetch_jobspy_jobs([]), ([], False))
        data = Mock()
        row = Mock()
        row.where.return_value.to_dict.return_value = {'site': 'indeed', 'id': 'a', 'title': 'Engineer', 'company': 'Sample', 'job_url': 'https://example.test/job'}
        data.iterrows.return_value = [(0, row)]
        scrape = Mock(return_value=data)
        with patch.object(jobs.importlib.util, 'find_spec', return_value=Mock()), patch.dict(sys.modules, {'jobspy': Mock(scrape_jobs=scrape)}):
            results, available = jobs.fetch_jobspy_jobs([{'query': 'Engineer', 'location': 'Chicago', 'remoteOnly': True}])
        self.assertTrue(available)
        self.assertEqual(len(results), 1)
        self.assertTrue(scrape.call_args.kwargs['is_remote'])

    def test_ingestion_isolates_source_failure_batches_uploads_and_prunes_empty_pool(self):
        client = Mock()
        client.fetch_job_queries.return_value = {'atsBoards': [{'provider': 'lever', 'slug': 'sample'}, {'provider': 'ashby', 'slug': 'other'}]}
        sizes = []
        def submit(postings):
            sizes.append(len(postings))
            return {'upsertedCount': len(postings)}
        client.submit_jobs_batch.side_effect = submit
        postings = [jobs.normalize('lever', 'sample', {'id': i, 'title': 'Engineer', 'url': f'https://example.test/{i}'}) for i in range(205)]
        with patch.object(jobs, 'fetch_lever_board', return_value=postings), patch.object(jobs, 'fetch_ashby_board', side_effect=TimeoutError), patch.object(jobs, 'fetch_remotive_jobs', return_value=[]), patch.object(jobs, 'fetch_jobspy_jobs', return_value=([], False)):
            stats = jobs.run_job_ingest_tick(client)
        self.assertEqual(stats['upserted'], 205)
        self.assertEqual(stats['source_failures'], 1)
        self.assertEqual(sizes, [100, 100, 5])

    def test_streaming_json_handles_split_utf8_and_limits_item_size(self):
        class TinyReads(io.BytesIO):
            def read(self, size=-1):
                return super().read(min(size, 3))
        raw = json.dumps({
            '0-legal-notice': 'Ignore embedded "jobs": [{"title": "trap"}] before real array',
            'job-count': 12345,
            'meta': {'nested': [1, 2, 3]},
            'jobs': [{'title': 'Ingénieur'}, {'title': '工程师'}],
        }, ensure_ascii=False).encode()
        with patch('urllib.request.urlopen', return_value=TinyReads(raw)):
            self.assertEqual(list(jobs.iter_json_jobs('https://example.test/jobs')), [{'title': 'Ingénieur'}, {'title': '工程师'}])
        with patch('urllib.request.urlopen', return_value=TinyReads(b'[{"title":"TopLevel"}]')):
            self.assertEqual(list(jobs.iter_json_jobs('https://example.test/lever', None)), [{'title': 'TopLevel'}])
        with patch('urllib.request.urlopen', return_value=io.BytesIO(b'{"jobs":[{"title":"broken"}')):
            with self.assertRaisesRegex(ValueError, 'Incomplete'):
                list(jobs.iter_json_jobs('https://example.test/jobs'))

    def test_discovery_hmac_binds_path_nonce_and_utf8_body(self):
        response = Mock()
        response.read.return_value = b'{}'
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        with patch('urllib.request.urlopen', return_value=response) as fetch:
            WorkerSyncClient('https://example.test', 'synthetic-secret-at-least-32-characters').submit_jobs_batch([])
        request = fetch.call_args.args[0]
        self.assertIsNotNone(request.get_header('X-sync-nonce'))
        self.assertEqual(json.loads(request.data), {'postings': []})


class SchedulerTests(unittest.TestCase):
    def test_starts_immediately_then_every_four_hours_without_waiting_on_worker(self):
        import daemon
        first, second = Mock(), Mock()
        first.poll.return_value = None
        with patch.object(daemon.subprocess, 'Popen', side_effect=[first, second]) as launch, patch.object(daemon.time, 'monotonic', return_value=0) as clock:
            scheduler = daemon.JobIngestScheduler(pathlib.Path('/tmp/synthetic-discovery-status.json'))
            scheduler.tick()
            launch.assert_called_once()
            first.wait.assert_not_called()
            first.poll.return_value = 0
            first.returncode = 0
            clock.return_value = 600
            scheduler.tick()
            self.assertEqual(launch.call_count, 1)
            clock.return_value = 14400
            scheduler.tick()
            self.assertEqual(launch.call_count, 2)

    def test_hung_worker_is_killed_and_shutdown_terminates_active_work(self):
        import daemon
        process = Mock()
        process.poll.return_value = None
        with patch.object(daemon.subprocess, 'Popen', return_value=process), patch.object(daemon.time, 'monotonic', return_value=0) as clock:
            scheduler = daemon.JobIngestScheduler(pathlib.Path('/tmp/synthetic-discovery-status.json'))
            scheduler.tick()
            clock.return_value = 1801
            scheduler.tick()
            process.kill.assert_called_once()
            self.assertEqual(scheduler.status()['error'], 'worker_timed_out')
            clock.return_value = 14400
            scheduler.tick()
            scheduler.close()
            process.terminate.assert_called_once()


if __name__ == '__main__':
    unittest.main()
