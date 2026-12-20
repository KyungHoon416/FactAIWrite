from unittest import TestCase
from unittest.mock import Mock
from types import SimpleNamespace
from fastapi import FastAPI
from fastapi.testclient import TestClient
from web_starter.members import MemberStore
from web_starter.accounts import build_router


class AccountAdmin(TestCase):
    def setUp(self):
        db = Mock()
        self.store = MemberStore(db)
        self.store.fs = SimpleNamespace(transactional=lambda f:f, SERVER_TIMESTAMP="now")
        self.store.delete_member = Mock()
        self.store.account_stats = Mock(return_value={})
        self.refs = {name:Mock() for name in ("users","subscriptions","adminAuditLogs")}
        db.collection.side_effect = lambda name:self.refs[name]
        self.member = {"username":"testuser","roleMirror":"member"}
        self.sub = {}
        for name, data in [("users",self.member),("subscriptions",self.sub)]:
            self.refs[name].document.return_value.get.return_value.to_dict.return_value=data
        self.backend = Mock(members=self.store)
        self.backend.verify.side_effect=lambda role:dict(uid="root",role=role)
        self.backend._auth.get_user.return_value.custom_claims={}
        app = FastAPI()
        app.include_router(build_router(lambda:self.backend))
        self.client = TestClient(app)
        self.headers = {"Authorization":"Bearer admin"}

    def remove(self,uid="test",role="admin",confirm="testuser"):
        return self.client.request("DELETE","/api/admin/accounts/"+uid,
                                   headers={"Authorization":"Bearer "+role},
                                   json={"confirm":confirm,"reason":"test"}).status_code

    def test_denied(self):
        self.assertEqual(self.remove(role="member"),403)
        self.assertEqual(self.remove("root"),403)
        self.assertEqual(self.remove(confirm="other"),422)
        self.sub.update(status="active",autoRenew=True)
        self.assertEqual(self.remove(),409)
        self.sub.clear()
        self.backend._auth.get_user.return_value.custom_claims={"role":"admin"}
        self.assertEqual(self.remove(),403)
        self.store.delete_member.assert_not_called()
        self.backend._auth.update_user.assert_not_called()

    def test_cleanup(self):
        self.assertEqual(self.remove(),200)
        self.backend._auth.update_user.assert_called_once_with("test",disabled=True)
        self.store.delete_member.assert_called_once_with("test",keep_profile=True)
        self.backend.delete_auth_user.assert_called_once_with("test")
        self.store.db.batch.return_value.commit.assert_called_once()

    def test_page(self):
        self.backend.search_users.return_value=[dict(uid=str(i)) for i in range(21)]
        url="/api/admin/accounts?q=foo&after=abc"
        data=self.client.get(url,headers=self.headers).json()
        self.backend.search_users.assert_called_once_with("foo",21,"abc")
        self.assertEqual(len(data["accounts"]),20)
        self.assertEqual(data["next_cursor"],"19")
