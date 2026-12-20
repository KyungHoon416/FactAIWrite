"""Inclusive calendar dates shared by admin reports."""
from datetime import date, datetime, timedelta, timezone
from fastapi import HTTPException

KST = timezone(timedelta(hours=9))


def report_dates(days, start=None, end=None, now=None):
    today = (now or datetime.now(KST)).astimezone(KST).date()
    if start is None and end is None:
        return today - timedelta(days=days - 1), today
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
        if first.isoformat() != start or last.isoformat() != end or first > last or last > today:
            raise ValueError
        return first, last
    except (ValueError, TypeError):
        raise HTTPException(422, "시작일과 종료일을 오늘까지의 날짜로 순서대로 입력해 주세요.") from None
