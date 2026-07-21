import { GENERATED_BANNER, type AppModel, type Entity, type FileWrite, type SmokeCheck } from '../model'
import { frontendFiles, type Decisions } from './ts'

/**
 * Curated templates for the Python profile: a dependency-free app on the standard library (http.server, unittest),
 * so every check can run offline in the sandbox workspace. Same task graph and API as the TypeScript profile.
 */

const hdr = `# ${GENERATED_BANNER}\n`
const j = (v: unknown) => JSON.stringify(v)
const pyStr = (s: string) => j(s)
// JSON booleans and null differ from Python literals, so data is embedded as a JSON string and parsed at import time.
const jsonConst = (name: string, v: unknown) => name + ' = json.loads(' + pyStr(j(v)) + ')\n'

export const PY_ANCHOR_IMPORTS = '# ANVIL:IMPORTS'
export const PY_ANCHOR_ROUTES = '    # ANVIL:ROUTES'

export function pyScaffoldFiles(m: AppModel): FileWrite[] {
  const f = (path: string, content: string): FileWrite => ({ path, op: 'add', content })
  return [
    f('requirements.txt', '# No third-party dependencies: the app uses the Python standard library only.\n'),
    f('.gitignore', '__pycache__/\n*.pyc\ndata/\n.env\n'),
    f('MACHINE_GENERATED.md', '# Machine-generated code\n\n' + GENERATED_BANNER + '\n'),
    f('README.md', '# ' + m.name + '\n\n> ' + GENERATED_BANNER + '\n\n' + m.summary + '\n\n## Run\n\n```\nPORT=3000 python3 -m app\npython3 -m unittest discover -s tests -t .\n```\n'),
    f('app/__init__.py', hdr),
    f('app/__main__.py', hdr + 'from .server import main\n\nmain()\n'),
    f('app/config.py', hdr + 'import os\nfrom typing import Dict, Optional\n\n\ndef load_config(env: Optional[Dict[str, str]] = None) -> Dict[str, object]:\n    env = os.environ if env is None else env\n    return {"port": int(env.get("PORT", "3000")), "data_file": None}\n'),
    f('app/router.py', PY_ROUTER),
    f('app/server.py', PY_SERVER),
    f('app/routes/__init__.py', hdr + PY_ANCHOR_IMPORTS + '\n\n\ndef register_routes(r):\n    del r\n' + PY_ANCHOR_ROUTES + '\n'),
    f('tests/__init__.py', ''),
    f('tests/helpers.py', PY_HELPERS),
    f('tests/test_health.py', hdr + 'import unittest\nfrom .helpers import start_app, api\n\n\nclass Health(unittest.TestCase):\n    def test_R_0_health_endpoint_answers_ok(self):\n        app = start_app()\n        try:\n            status, body, _ = api(app.base, "GET", "/healthz")\n            self.assertEqual(status, 200)\n            self.assertEqual(body, {"status": "ok"})\n        finally:\n            app.close()\n'),
    f('public/.gitkeep', ''),
  ]
}

const PY_ROUTER = hdr + `import json
import re
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, unquote, urlparse

MAX_BODY = 100 * 1024


class HttpError(Exception):
    def __init__(self, status: int, message: str, fields: Optional[Dict[str, str]] = None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.fields = fields


class Ctx:
    def __init__(self, app, headers, params, query, body):
        self.app = app
        self.headers = headers
        self.params = params
        self.query = query
        self.body = body
        self.user = None


class Reply:
    def __init__(self, status: int, body: Any = None, text: Optional[str] = None, headers: Optional[Dict[str, str]] = None):
        self.status = status
        self.body = body
        self.text = text
        self.headers = headers or {}


class Router:
    def __init__(self, app):
        self.app = app
        self.routes: List[Tuple[str, List[str], Callable]] = []
        self.middleware: List[Callable] = []

    def use(self, mw: Callable) -> None:
        self.middleware.append(mw)

    def add(self, method: str, pattern: str, handler: Callable) -> None:
        self.routes.append((method, [p for p in pattern.split("/") if p], handler))

    def get(self, p, h): self.add("GET", p, h)
    def post(self, p, h): self.add("POST", p, h)
    def put(self, p, h): self.add("PUT", p, h)
    def delete(self, p, h): self.add("DELETE", p, h)

    def dispatch(self, method: str, raw_path: str, headers, raw_body: bytes) -> Optional[Reply]:
        url = urlparse(raw_path)
        segs = [s for s in url.path.split("/") if s]
        matched = None
        for m, parts, handler in self.routes:
            if m == method and len(parts) == len(segs) and all(p.startswith(":") or p == s for p, s in zip(parts, segs)):
                matched = (handler, parts)
                break
        if matched is None and not url.path.startswith("/api/"):
            return None
        params = {}
        if matched:
            params = {p[1:]: unquote(s) for p, s in zip(matched[1], segs) if p.startswith(":")}
        ctx = Ctx(self.app, headers, params, parse_qs(url.query), None)
        try:
            for mw in self.middleware:
                mw(ctx, url.path)
            if matched is None:
                raise HttpError(404, "Not found")
            if method in ("POST", "PUT") and raw_body:
                if len(raw_body) > MAX_BODY:
                    raise HttpError(413, "Request body too large")
                try:
                    ctx.body = json.loads(raw_body.decode("utf-8"))
                except ValueError:
                    raise HttpError(400, "Malformed JSON")
            return matched[0](ctx)
        except HttpError as e:
            return Reply(e.status, {"error": e.message, "fields": e.fields})
`

const PY_SERVER = hdr + `import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .config import load_config
from .router import Reply, Router
from .routes import register_routes

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}
PUBLIC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public")


class App:
    def __init__(self, config):
        self.config = config
        self.data = {}


def build_server(config=None, port=None):
    config = config or load_config()
    router = Router(App(config))
    router.get("/healthz", lambda ctx: Reply(200, {"status": "ok"}))
    register_routes(router)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, reply):
            headers = {"x-content-type-options": "nosniff"}
            headers.update(reply.headers)
            if reply.text is not None:
                payload = reply.text.encode("utf-8")
                headers.setdefault("content-type", "text/plain; charset=utf-8")
            elif reply.body is None:
                payload = b""
            else:
                payload = json.dumps(reply.body).encode("utf-8")
                headers["content-type"] = "application/json; charset=utf-8"
            self.send_response(reply.status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _handle(self):
            length = int(self.headers.get("content-length") or 0)
            raw = self.rfile.read(min(length, 200 * 1024)) if length else b""
            try:
                reply = router.dispatch(self.command, self.path, self.headers, raw)
            except Exception:  # noqa: BLE001 - never leak internals
                reply = Reply(500, {"error": "Internal error"})
            if reply is None and self.command == "GET":
                name = self.path.split("?")[0].lstrip("/") or "index.html"
                if re.match(r"^[A-Za-z0-9_-]+\\.(html|js|css)$", name) and os.path.exists(os.path.join(PUBLIC, name)):
                    with open(os.path.join(PUBLIC, name), "r", encoding="utf-8") as fh:
                        reply = Reply(200, text=fh.read(), headers={"content-type": TYPES[os.path.splitext(name)[1]]})
            self._send(reply or Reply(404, {"error": "Not found"}))

        do_GET = do_POST = do_PUT = do_DELETE = _handle

    return ThreadingHTTPServer(("127.0.0.1", config["port"] if port is None else port), Handler)


def main():
    config = load_config()
    server = build_server(config)
    print("listening on", config["port"], flush=True)
    server.serve_forever()
`

const PY_HELPERS = hdr + `import json
import os
import tempfile
import threading
import urllib.error
import urllib.request

from app.config import load_config
from app.server import build_server


class Running:
    def __init__(self, server, thread, base):
        self.server = server
        self.thread = thread
        self.base = base

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def start_app(env=None):
    folder = tempfile.mkdtemp(prefix="anvil-app-")
    merged = {"PORT": "0", "DATA_FILE": os.path.join(folder, "db.json")}
    merged.update(env or {})
    server = build_server(load_config(merged), port=0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return Running(server, thread, "http://127.0.0.1:%d" % server.server_address[1])


def api(base, method, path, body=None, token=None):
    headers = {}
    data = None
    if body is not None:
        headers["content-type"] = "application/json"
        data = body.encode() if isinstance(body, str) else json.dumps(body).encode()
    if token:
        headers["authorization"] = "Bearer " + token
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            status, text = res.status, res.read().decode()
    except urllib.error.HTTPError as e:
        status, text = e.code, e.read().decode()
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = None
    return status, parsed, text
`

export function pyArchitectureFiles(m: AppModel, d: Decisions, reqLines: string[]): FileWrite[] {
  const fields: Record<string, unknown[]> = {}
  for (const e of m.entities) fields[e.name] = e.fields.map((x) => ({ name: x.name, type: x.type, required: x.required, enum: x.enum ?? null }))
  const contracts = hdr + 'import json\n\nAPI_PREFIX = ' + pyStr(d.api_prefix) + '\n' + jsonConst('FIELDS', fields) + jsonConst('ENTITIES', m.entities.map((e) => ({ name: e.name, plural: e.plural, label: e.label, pluralLabel: e.pluralLabel }))) + 'CURRENCY = ' + (m.currency ? pyStr(m.currency) : 'None') + '\n'
  const doc = '# Architecture\n\n> ' + GENERATED_BANNER + '\n\n## Decisions\n\n' + Object.entries(d).map(([k, v]) => '- **' + k + '**: ' + v).join('\n') + '\n\n## Requirements\n\n' + reqLines.map((l) => '- ' + l).join('\n') + '\n'
  return [{ path: 'app/contracts.py', op: 'add', content: contracts }, { path: 'docs/ARCHITECTURE.md', op: 'add', content: doc }]
}

export function pyDataFiles(m: AppModel, d: Decisions, opts: { flawBootEnv: boolean; unfixable: boolean }): FileWrite[] {
  void m
  const dataFile = d.storage === 'file' ? (opts.flawBootEnv ? 'require_env(env, "DATA_FILE")' : 'env.get("DATA_FILE", "data/db.json")') : 'None'
  const config = hdr + 'import os\nfrom typing import Dict, Optional\n\n\ndef require_env(env, name):\n    value = env.get(name)\n    if not value:\n        raise RuntimeError("Missing required environment variable " + name)\n    return value\n\n\ndef load_config(env: Optional[Dict[str, str]] = None) -> Dict[str, object]:\n    env = os.environ if env is None else env\n    return {"port": int(env.get("PORT", "3000")), "data_file": ' + dataFile + '}\n'
  const idExpr = d.id_format === 'sequence' ? 'str(self.seq)' : 'uuid.uuid4().hex'
  const store = hdr + 'import json\nimport os\nimport uuid\n\n\nclass Store:\n    def __init__(self, path=None):\n        self.path = path\n        self.tables = {}\n        self.seq = 0\n        if path and os.path.exists(path):\n            with open(path, "r", encoding="utf-8") as fh:\n                raw = json.load(fh)\n            self.seq = raw.get("seq", 0)\n            self.tables = raw.get("tables", {})\n\n    def _table(self, name):\n        return self.tables.setdefault(name, [])\n\n    def _save(self):\n        if not self.path:\n            return\n        os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)\n        with open(self.path, "w", encoding="utf-8") as fh:\n            json.dump({"seq": self.seq, "tables": self.tables}, fh)\n\n' +
    '    def list(self, name):\n        return list(self._table(name))\n\n    def get(self, name, row_id):\n        return next((r for r in self._table(name) if r["id"] == row_id), None)\n\n    def create(self, name, value):\n        self.seq += 1\n        row = dict(value)\n        row["id"] = ' + idExpr + '\n        self._table(name).append(row)\n        self._save()\n        return row\n\n    def update(self, name, row_id, value):\n        table = self._table(name)\n        for i, r in enumerate(table):\n            if r["id"] == row_id:\n                row = dict(value)\n                row["id"] = row_id\n                table[i] = row\n                self._save()\n                return row\n        return None\n\n    def remove(self, name, row_id):\n        table = self._table(name)\n        for i, r in enumerate(table):\n            if r["id"] == row_id:\n                del table[i]\n                self._save()\n                return True\n        return False\n\n\ndef get_store(app):\n    if "store" not in app.data:\n        app.data["store"] = Store(app.config["data_file"])\n    return app.data["store"]\n' +
    (opts.unfixable ? '\n\ndef broken(:\n' : '')
  const crud = hdr + 'import re\n\nfrom .contracts import API_PREFIX, FIELDS\nfrom .router import HttpError, Reply\nfrom .store import get_store\n\nDATE = re.compile(r"^\\d{4}-\\d{2}-\\d{2}$")\n\n\ndef validate(fields, body):\n    if not isinstance(body, dict):\n        raise HttpError(422, "Expected a JSON object", {"body": "object required"})\n    out, errors = {}, {}\n    for f in fields:\n        v = body.get(f["name"])\n        if v is None or v == "":\n            if f["required"]:\n                errors[f["name"]] = "required"\n            continue\n        t = f["type"]\n        if t == "number" and (isinstance(v, bool) or not isinstance(v, (int, float))):\n            errors[f["name"]] = "must be a number"\n        elif t == "boolean" and not isinstance(v, bool):\n            errors[f["name"]] = "must be true or false"\n        elif t == "date" and not (isinstance(v, str) and DATE.match(v)):\n            errors[f["name"]] = "must be YYYY-MM-DD"\n        elif t == "enum" and str(v) not in (f.get("enum") or []):\n            errors[f["name"]] = "must be one of " + ", ".join(f.get("enum") or [])\n        elif t == "string" and (not isinstance(v, str) or len(v) > 2000):\n            errors[f["name"]] = "must be text up to 2000 characters"\n        else:\n            out[f["name"]] = v\n    if errors:\n        raise HttpError(422, "Validation failed", errors)\n    return out\n\n\n' +
    'def register_crud(r, name, plural, fields=None):\n    fields = FIELDS.get(name, []) if fields is None else fields\n    base = API_PREFIX + "/" + plural\n\n    def store():\n        return get_store(r.app)\n\n    def list_rows(ctx):\n        term = (ctx.query.get("q") or [""])[0].lower()\n        rows = [x for x in store().list(name) if not term or term in str(x).lower()]\n        return Reply(200, rows)\n\n    def create(ctx):\n        return Reply(201, store().create(name, validate(fields, ctx.body)))\n\n    def read(ctx):\n        row = store().get(name, ctx.params["id"])\n        if row is None:\n            raise HttpError(404, "Not found")\n        return Reply(200, row)\n\n    def update(ctx):\n        row = store().update(name, ctx.params["id"], validate(fields, ctx.body))\n        if row is None:\n            raise HttpError(404, "Not found")\n        return Reply(200, row)\n\n    def delete(ctx):\n        if not store().remove(name, ctx.params["id"]):\n            raise HttpError(404, "Not found")\n        return Reply(204)\n\n    r.get(base, list_rows)\n    r.post(base, create)\n    r.get(base + "/:id", read)\n    r.put(base + "/:id", update)\n    r.delete(base + "/:id", delete)\n'
  const test = hdr + 'import os\nimport tempfile\nimport unittest\n\nfrom app.crud import validate\nfrom app.router import HttpError\nfrom app.store import Store\n\n\nclass StoreTests(unittest.TestCase):\n    def test_R_0_store_creates_reads_updates_removes(self):\n        s = Store(None)\n        row = s.create("things", {"name": "a"})\n        self.assertEqual(s.get("things", row["id"])["name"], "a")\n        self.assertEqual(s.update("things", row["id"], {"name": "b"})["name"], "b")\n        self.assertTrue(s.remove("things", row["id"]))\n        self.assertIsNone(s.get("things", row["id"]))\n\n    def test_R_0_store_persists_to_json_file(self):\n        path = os.path.join(tempfile.mkdtemp(), "db.json")\n        Store(path).create("things", {"name": "kept"})\n        self.assertEqual(Store(path).list("things")[0]["name"], "kept")\n\n    def test_R_0_validate_reports_every_bad_field(self):\n        fields = [{"name": "n", "type": "number", "required": True}, {"name": "s", "type": "string", "required": True}]\n        with self.assertRaises(HttpError) as ctx:\n            validate(fields, {"n": "x"})\n        self.assertEqual(ctx.exception.status, 422)\n        self.assertIn("n", ctx.exception.fields)\n        self.assertIn("s", ctx.exception.fields)\n'
  return [
    { path: 'app/config.py', op: 'modify', content: config },
    { path: 'app/store.py', op: 'add', content: store },
    { path: 'app/crud.py', op: 'add', content: crud },
    { path: 'tests/test_store.py', op: 'add', content: test },
  ]
}

export function pyAuthFiles(): FileWrite[] {
  const auth = hdr + 'import hashlib\nimport hmac\nimport os\nimport re\nimport time\n\nfrom .router import HttpError, Reply\nfrom .store import get_store\n\nSECRET = os.urandom(32)\nTTL = 12 * 3600\n\n\ndef _hash(password, salt):\n    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 120000).hex()\n\n\ndef _sign(user_id):\n    body = user_id + "." + str(int(time.time()) + TTL)\n    return body + "." + hmac.new(SECRET, body.encode(), "sha256").hexdigest()\n\n\ndef verify_token(token):\n    parts = token.split(".")\n    if len(parts) != 3:\n        return None\n    want = hmac.new(SECRET, (parts[0] + "." + parts[1]).encode(), "sha256").hexdigest()\n    if not hmac.compare_digest(want, parts[2]):\n        return None\n    return parts[0] if int(parts[1]) > time.time() else None\n\n\ndef _credentials(body):\n    body = body if isinstance(body, dict) else {}\n    email = str(body.get("email", "")).strip().lower()\n    password = str(body.get("password", ""))\n    if not re.match(r"^[^\\s@]+@[^\\s@]+$", email):\n        raise HttpError(422, "Validation failed", {"email": "must be an email address"})\n    if len(password) < 10:\n        raise HttpError(422, "Validation failed", {"password": "use at least 10 characters"})\n    return email, password\n\n\n' +
    'def register_auth(r):\n    def guard(ctx, path):\n        if not path.startswith("/api/") or path.startswith("/api/auth/"):\n            return\n        header = ctx.headers.get("authorization") or ""\n        uid = verify_token(header[7:]) if header.startswith("Bearer ") else None\n        if not uid:\n            raise HttpError(401, "Authentication required")\n        ctx.user = uid\n\n    def register(ctx):\n        email, password = _credentials(ctx.body)\n        store = get_store(r.app)\n        if any(u["email"] == email for u in store.list("users")):\n            raise HttpError(409, "Email already registered")\n        salt = os.urandom(16).hex()\n        user = store.create("users", {"email": email, "salt": salt, "hash": _hash(password, salt)})\n        return Reply(201, {"token": _sign(user["id"]), "user": {"id": user["id"], "email": email}})\n\n    def login(ctx):\n        email, password = _credentials(ctx.body)\n        user = next((u for u in get_store(r.app).list("users") if u["email"] == email), None)\n        ok = bool(user) and hmac.compare_digest(_hash(password, user["salt"]), user["hash"])\n        if not user or not ok:\n            raise HttpError(401, "Email or password is not right")\n        return Reply(200, {"token": _sign(user["id"]), "user": {"id": user["id"], "email": email}})\n\n    r.use(guard)\n    r.post("/api/auth/register", register)\n    r.post("/api/auth/login", login)\n'
  const test = hdr + 'import unittest\nfrom .helpers import start_app, api\n\n\nclass AuthTests(unittest.TestCase):\n    def test_R_AUTH_register_then_login_returns_a_working_token(self):\n        app = start_app()\n        try:\n            creds = {"email": "a@example.test", "password": "long-enough-pass"}\n            self.assertEqual(api(app.base, "POST", "/api/auth/register", creds)[0], 201)\n            self.assertEqual(api(app.base, "POST", "/api/auth/register", creds)[0], 409)\n            self.assertEqual(api(app.base, "POST", "/api/auth/login", {"email": "a@example.test", "password": "wrong-password-1"})[0], 401)\n            status, body, _ = api(app.base, "POST", "/api/auth/login", creds)\n            self.assertEqual(status, 200)\n            self.assertTrue(body["token"])\n        finally:\n            app.close()\n\n    def test_R_AUTH_protected_routes_need_a_bearer_token(self):\n        app = start_app()\n        try:\n            self.assertEqual(api(app.base, "GET", "/api/anything")[0], 401)\n        finally:\n            app.close()\n'
  return [{ path: 'app/auth.py', op: 'add', content: auth }, { path: 'tests/test_auth.py', op: 'add', content: test }]
}

export function pyEntityFiles(m: AppModel, e: Entity, reqRef: string, opts: { flawDebugLog: boolean }): FileWrite[] {
  const route = hdr + 'from ..crud import register_crud\n\n\ndef register_' + e.plural + '(r):\n    """' + e.pluralLabel + ': ' + reqRef + '."""\n' + (opts.flawDebugLog ? '    print("DEBUG registering ' + e.plural + '")\n' : '') + '    register_crud(r, ' + pyStr(e.name) + ', ' + pyStr(e.plural) + ')\n'
  const body = Object.fromEntries(e.fields.map((x) => [x.name, x.sample]))
  const authLine = m.auth === 'token' ? '            token = api(app.base, "POST", "/api/auth/register", {"email": "e@example.test", "password": "long-enough-pass"})[1]["token"]\n' : '            token = None\n'
  const rn = reqRef.replace('-', '_')
  const test = hdr + 'import json\nimport unittest\nfrom .helpers import start_app, api\n\nBODY = json.loads(' + pyStr(j(body)) + ')\n\n\nclass ' + e.label.replace(/\s/g, '') + 'Tests(unittest.TestCase):\n    def test_' + rn + '_' + e.name + '_create_read_update_delete(self):\n        app = start_app()\n        try:\n' + authLine + '            status, created, _ = api(app.base, "POST", "/api/' + e.plural + '", BODY, token)\n            self.assertEqual(status, 201)\n            rid = created["id"]\n            self.assertEqual(api(app.base, "GET", "/api/' + e.plural + '/" + rid, None, token)[0], 200)\n            self.assertEqual(api(app.base, "PUT", "/api/' + e.plural + '/" + rid, BODY, token)[0], 200)\n            self.assertEqual(api(app.base, "DELETE", "/api/' + e.plural + '/" + rid, None, token)[0], 204)\n            self.assertEqual(api(app.base, "GET", "/api/' + e.plural + '/" + rid, None, token)[0], 404)\n        finally:\n            app.close()\n\n    def test_' + rn + '_' + e.name + '_rejects_missing_required_fields(self):\n        app = start_app()\n        try:\n' + authLine + '            status, body, _ = api(app.base, "POST", "/api/' + e.plural + '", {}, token)\n            self.assertEqual(status, 422)\n            self.assertTrue(body["fields"])\n        finally:\n            app.close()\n'
  return [{ path: 'app/routes/' + e.name + '.py', op: 'add', content: route }, { path: 'tests/test_' + e.name + '.py', op: 'add', content: test }]
}

export function pyCsvFiles(m: AppModel): FileWrite[] {
  const csv = hdr + 'import re\n\n\ndef cell(v):\n    s = "" if v is None else str(v)\n    if re.match(r"^[=+\\-@\\t\\r]", s):\n        s = "\'" + s\n    if re.search(r"[\\",\\n\\r]", s):\n        s = \'"\' + s.replace(\'"\', \'""\') + \'"\'\n    return s\n\n\ndef to_csv(columns, rows):\n    lines = [",".join(cell(c) for c in columns)]\n    lines += [",".join(cell(r.get(c)) for c in columns) for r in rows]\n    return "\\n".join(lines) + "\\n"\n'
  const routes = hdr + 'import json\n\nfrom .contracts import FIELDS\nfrom .csv_export import to_csv\nfrom .router import Reply\nfrom .store import get_store\n\n' + jsonConst('EXPORTS', m.csvExport.map((n) => { const e = m.entities.find((x) => x.name === n)!; return { name: e.name, plural: e.plural } })) + '\n\ndef register_csv(r):\n    for item in EXPORTS:\n        def handler(ctx, name=item["name"]):\n            columns = [f["name"] for f in FIELDS.get(name, [])]\n            return Reply(200, text=to_csv(["id"] + columns, get_store(r.app).list(name)), headers={"content-type": "text/csv; charset=utf-8"})\n        r.get("/api/" + item["plural"] + ".csv", handler)\n'
  const test = hdr + 'import unittest\n\nfrom app.csv_export import cell, to_csv\n\n\nclass CsvTests(unittest.TestCase):\n    def test_R_CSV_cells_with_commas_and_quotes_are_quoted(self):\n        self.assertEqual(cell(\'a,"b"\'), \'"a,""b"""\')\n\n    def test_R_CSV_formula_looking_cells_are_neutralised(self):\n        self.assertEqual(cell("=SUM(A1)"), "\'=SUM(A1)")\n\n    def test_R_CSV_header_row_comes_first(self):\n        self.assertEqual(to_csv(["a", "b"], [{"a": 1, "b": 2}]), "a,b\\n1,2\\n")\n'
  return [{ path: 'app/csv_export.py', op: 'add', content: csv }, { path: 'app/routes/csv_routes.py', op: 'add', content: routes.replaceAll('from .', 'from ..') }, { path: 'tests/test_csv.py', op: 'add', content: test }]
}

export const pyRegistrations = (m: AppModel) => {
  const imports: string[] = [], calls: string[] = []
  if (m.auth === 'token') { imports.push('from ..auth import register_auth'); calls.push('    register_auth(r)') }
  for (const e of m.entities) { imports.push(`from .${e.name} import register_${e.plural}`); calls.push(`    register_${e.plural}(r)`) }
  if (m.csvExport.length) { imports.push('from .csv_routes import register_csv'); calls.push('    register_csv(r)') }
  return { imports, calls }
}

export function pyRoutesIndex(m: AppModel): FileWrite {
  const { imports, calls } = pyRegistrations(m)
  return { path: 'app/routes/__init__.py', op: 'modify', content: hdr + imports.join('\n') + '\n' + PY_ANCHOR_IMPORTS + '\n\n\ndef register_routes(r):\n' + calls.join('\n') + '\n' + PY_ANCHOR_ROUTES + '\n' }
}

export function pyInsertAtAnchors(content: string, imports: string[], calls: string[]): string {
  return content
    .replace(PY_ANCHOR_IMPORTS, imports.join('\n') + '\n' + PY_ANCHOR_IMPORTS)
    .replace(PY_ANCHOR_ROUTES, calls.join('\n') + '\n' + PY_ANCHOR_ROUTES)
    .replace('    del r\n', '')
}

export const pyFrontendFiles = (m: AppModel): FileWrite[] => frontendFiles(m)

export function pyAcceptanceFiles(checks: { ref: string; text: string; check: SmokeCheck }[]): FileWrite[] {
  const cases = checks.map((c, i) => '    def test_' + c.ref.replace('-', '_') + '_' + i + '(self):\n        """' + c.text.replace(/"/g, "'") + '"""\n        run(json.loads(' + pyStr(j(c.check.steps)) + '))\n').join('\n')
  const t = hdr + 'import json\nimport re\nimport unittest\nimport uuid\nfrom .helpers import start_app, api\n\n\ndef dig(v, path):\n    for k in path.split("."):\n        if v is None:\n            return None\n        v = v.get(k) if isinstance(v, dict) else None\n    return v\n\n\ndef fill(s, variables):\n    return re.sub(r"\\{\\{(\\w+)\\}\\}", lambda m: variables.get(m.group(1), ""), s)\n\n\ndef run(steps):\n    app = start_app()\n    variables = {"uniq": uuid.uuid4().hex[:8]}\n    try:\n        for s in steps:\n            status, body, text = api(app.base, s["method"], fill(s["path"], variables), json.loads(fill(json.dumps(s["body"]), variables)) if "body" in s else None, variables.get("token") if s.get("auth") else None)\n            assert status == s["expectStatus"], "%s %s -> %s" % (s["method"], s["path"], status)\n            for k, v in (s.get("expectJson") or {}).items():\n                assert dig(body, k) == v\n            if s.get("expectText"):\n                assert s["expectText"] in text\n            for name, p in (s.get("save") or {}).items():\n                variables[name] = str(dig(body, p))\n    finally:\n        app.close()\n\n\nclass Acceptance(unittest.TestCase):\n' + cases
  return [{ path: 'tests/test_acceptance.py', op: 'add', content: t }]
}
