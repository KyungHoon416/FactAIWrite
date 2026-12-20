from datetime import date, datetime, timezone
from unittest import TestCase
from unittest.mock import Mock

from fastapi import HTTPException
from web_starter.report_dates import report_dates
from web_starter.members import MemberStore
from web_starter.traffic import TrafficStore


class ReportDates(TestCase):
    def test_kst(self):
        now = datetime(2025, 1, 1, 15, tzinfo=timezone.utc)
        self.assertEqual(report_dates(7, now=now), (date(2024,12,27), date(2025,1,2)))
        for first, last in [('2025-01-01',None),('2025-01-02','2025-01-01'),
                            ('2025-01-01','2025-01-03'),('2024-02-30','2024-03-01')]:
            with self.assertRaises(HTTPException):
                report_dates(7, first, last, now)

    def test_both_reports(self):
        period = report_dates(7, '2025-01-02', '2025-01-02')
        db = Mock()
        collection = db.collection.return_value
        lower = collection.where.return_value
        lower.where.return_value.stream.return_value = []
        sales = MemberStore(db).revenue(7, period)
        self.assertEqual(sales["days"], 1)
        for i, field in enumerate(["paidAt", "refundedAt"]):
            start = collection.where.call_args_list[i].kwargs["filter"]
            end = lower.where.call_args_list[i].kwargs["filter"]
            self.assertEqual((start.field_path,start.op_string,start.value.astimezone(timezone.utc)),
                             (field,">=",datetime(2025,1,1,15,tzinfo=timezone.utc)))
            self.assertEqual((end.field_path,end.op_string,end.value.astimezone(timezone.utc)),
                             (field,"<",datetime(2025,1,2,15,tzinfo=timezone.utc)))
        traffic = TrafficStore(db).report(7, period=period)
        self.assertEqual(traffic["from"], sales["from"])
        self.assertEqual(traffic["to"], sales["to"])
        self.assertEqual(lower.where.call_args.kwargs["filter"].op_string, "<=")
