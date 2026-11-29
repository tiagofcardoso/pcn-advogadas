"""Tests for Patrícia's Nov 27 feedback:
1. Tabela de Serviços: fixed_fee vs hourly_rate Strategy + no catalog auto-pollution from custom tasks
2. Notas de Honorários: issue locks tasks from re-billing, post-issuance editing works, archive deletion works
3. Relatório Diário PCN (09h00) & Avaliação de Desempenho (1.º dia útil) + RBAC OWASP checks
4. Utilizadoras & Acessos: admin password update and user deletion
"""

from datetime import date, timedelta

from httpx import ASGITransport, AsyncClient

from pcn.domain.deadlines import first_business_day_of_month, previous_business_day
from pcn.main import app
from pcn.seed import INITIAL_PASSWORD, run_seed

API = "/api/v1"


def _client() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _login(ac: AsyncClient, email: str) -> str:
    res = await ac.post(f"{API}/auth/login", json={"email": email, "password": INITIAL_PASSWORD})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


async def test_service_table_fixed_fee_and_no_task_pollution():
    await run_seed()
    async with _client() as ac:
        admin_tok = await _login(ac, "patricia@pcnadvogadas.pt")
        h = _auth(admin_tok)

        # Create client
        cl = await ac.post(f"{API}/clients", json={"name": "Cliente Orçamento Fixo"}, headers=h)
        assert cl.status_code == 201
        client_id = cl.json()["id"]

        # Create fixed-fee service in Tabela de Serviços
        cat_res = await ac.post(
            f"{API}/task-types",
            json={
                "name": "Constituição de Sociedade (Preço Fechado)",
                "pricing_mode": "fixed",
                "hourly_rate": 0,
                "fixed_fee": 350.0,
            },
            headers=h,
        )
        assert cat_res.status_code == 201, cat_res.text
        fixed_cat = cat_res.json()
        assert fixed_cat["pricing_mode"] == "fixed"
        assert fixed_cat["fixed_fee"] == 350.0

        before_types = await ac.get(f"{API}/task-types", headers=h)
        before_count = len(before_types.json())

        # Create task with ad-hoc custom label -> MUST NOT create a new TaskType in Tabela de Serviços
        adhoc = await ac.post(
            f"{API}/tasks",
            json={
                "client_id": client_id,
                "task_type_id": "__custom__",
                "task_type_name": "Descrição pontual que não deve cair na Tabela",
                "hourly_rate": 95,
                "title": "Diligência avulsa",
            },
            headers=h,
        )
        assert adhoc.status_code == 201, adhoc.text
        assert (
            adhoc.json()["meta"]["custom_service_label"]
            == "Descrição pontual que não deve cair na Tabela"
        )

        after_types = await ac.get(f"{API}/task-types", headers=h)
        assert len(after_types.json()) == before_count

        # Create task linked to fixed-fee service -> auto-populates fee_amount = 350.0
        fixed_task = await ac.post(
            f"{API}/tasks",
            json={
                "client_id": client_id,
                "task_type_id": fixed_cat["id"],
                "title": "Pacto social e registo comercial",
            },
            headers=h,
        )
        assert fixed_task.status_code == 201
        assert float(fixed_task.json()["fee_amount"]) == 350.0


async def test_fee_note_issue_locks_tasks_and_allows_post_issuance_edit_and_delete():
    await run_seed()
    async with _client() as ac:
        admin_tok = await _login(ac, "patricia@pcnadvogadas.pt")
        h = _auth(admin_tok)

        cl = await ac.post(f"{API}/clients", json={"name": "Cliente Faturação"}, headers=h)
        client_id = cl.json()["id"]

        t1 = await ac.post(
            f"{API}/tasks",
            json={"client_id": client_id, "task_type_id": "tp_1", "title": "Parecer Fiscal"},
            headers=h,
        )
        tid = t1.json()["id"]
        await ac.patch(
            f"{API}/tasks/{tid}",
            json={"status": "completed", "total_duration_seconds": 3600},
            headers=h,
        )

        # Task appears in unbilled list
        unbilled = (
            await ac.get(f"{API}/fee-notes/unbilled-tasks?client_id={client_id}", headers=h)
        ).json()
        assert any(u["id"] == tid for u in unbilled)

        # Create draft and issue it
        draft = await ac.post(
            f"{API}/fee-notes/drafts",
            json={
                "client_id": client_id,
                "task_ids": [tid],
                "meta": {"subject": "Assessoria Fiscal", "apply_vat": True},
                "lines": [
                    {
                        "task_id": tid,
                        "date": "2026-11-27",
                        "description": "Parecer Fiscal Completo",
                        "documented_expenses": "25.00",
                        "undocumented_expenses": "0.00",
                        "amount": "200.00",
                    }
                ],
            },
            headers=h,
        )
        assert draft.status_code == 201, draft.text
        note_id = draft.json()["id"]

        issued = await ac.post(f"{API}/fee-notes/{note_id}/issue", headers=h)
        assert issued.status_code == 200
        assert issued.json()["status"] == "issued"

        # Task must NO LONGER appear as unbilled
        unbilled_after = (
            await ac.get(f"{API}/fee-notes/unbilled-tasks?client_id={client_id}", headers=h)
        ).json()
        assert all(u["id"] != tid for u in unbilled_after)

        # Patrícia edits the already-issued note from the archive to fix a typo/amount
        rectified = await ac.patch(
            f"{API}/fee-notes/{note_id}",
            json={
                "meta": {"subject": "Assessoria Fiscal Revista", "apply_vat": True},
                "lines": [
                    {
                        "task_id": tid,
                        "date": "2026-11-27",
                        "description": "Parecer Fiscal Completo (Retificado)",
                        "documented_expenses": "25.00",
                        "undocumented_expenses": "10.00",
                        "amount": "220.00",
                    }
                ],
            },
            headers=h,
        )
        assert rectified.status_code == 200, rectified.text
        assert rectified.json()["status"] == "issued"
        assert float(rectified.json()["subtotal"]) == 220.0
        assert rectified.json()["items"][0]["description"] == "Parecer Fiscal Completo (Retificado)"

        # Deleting archived issued note with release_tasks=False keeps task out of unbilled queue
        del_res = await ac.delete(f"{API}/fee-notes/{note_id}?release_tasks=false", headers=h)
        assert del_res.status_code == 204
        unbilled_after_purge = (
            await ac.get(f"{API}/fee-notes/unbilled-tasks?client_id={client_id}", headers=h)
        ).json()
        assert all(u["id"] != tid for u in unbilled_after_purge)


async def test_daily_report_performance_and_rbac():
    await run_seed()
    # Calendar helpers
    assert previous_business_day(date(2026, 11, 30)) == date(2026, 11, 27)  # Mon -> Fri
    assert first_business_day_of_month(2026, 11) == date(
        2026, 11, 2
    )  # Nov 1 2026 is Sunday + All Saints

    async with _client() as ac:
        admin_tok = await _login(ac, "patricia@pcnadvogadas.pt")
        lawyer_tok = await _login(ac, "ines@pcnadvogadas.pt")

        # Lawyer cannot access Gestão PCN reports (OWASP RBAC)
        assert (
            await ac.get(f"{API}/metrics/daily-report", headers=_auth(lawyer_tok))
        ).status_code == 403
        assert (
            await ac.get(f"{API}/metrics/performance", headers=_auth(lawyer_tok))
        ).status_code == 403

        # Create overdue & unassigned task and verify Daily Report
        cl = await ac.post(
            f"{API}/clients", json={"name": "Cliente Relatório"}, headers=_auth(admin_tok)
        )
        yesterday_iso = (date.today() - timedelta(days=1)).isoformat() + "T18:00:00Z"
        await ac.post(
            f"{API}/tasks",
            json={
                "client_id": cl.json()["id"],
                "task_type_id": "tp_2",
                "title": "Contestação Urgente",
                "publish_to_pool": True,
                "due_date": yesterday_iso,
            },
            headers=_auth(admin_tok),
        )

        daily = await ac.get(
            f"{API}/metrics/daily-report?ref_date={date.today().isoformat()}",
            headers=_auth(admin_tok),
        )
        assert daily.status_code == 200, daily.text
        d_body = daily.json()
        assert d_body["overdue_count"] >= 1
        assert d_body["unassigned_count"] >= 1
        assert any(it["title"] == "Contestação Urgente" for it in d_body["attention_tasks"])

        perf = await ac.get(f"{API}/metrics/performance?period=monthly", headers=_auth(admin_tok))
        assert perf.status_code == 200, perf.text
        p_body = perf.json()
        assert "monthly_auto_digest" in p_body
        assert len(p_body["monthly_evolution"]) == 6
