"""Deterministic CLI wire fixtures. No network and no real credentials."""
import json
from pathlib import Path
import sys
import subprocess
import time

FLAGS = '--output-format --tools --strict-mcp-config --permission-mode --disable-slash-commands --no-session-persistence --setting-sources --disable --sandbox --ephemeral --output-schema --ignore-user-config --ignore-rules --input-format --settings --print-timeout --disable-hooks --disable-plugins --disable-mcp --effort --model --restricted --safe-mode'

def emit(provider, payload, denied=False):
    text = json.dumps(payload)
    if provider == 'claude':
        print(json.dumps({'type': 'result', 'subtype': 'error' if denied else 'success', 'is_error': denied, 'result': text, 'tools': [], 'mcp_servers': [], 'num_turns': 1}))
    elif provider == 'codex':
        print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}))
        print(json.dumps({'type': 'turn.failed' if denied else 'turn.completed'}))
    else:
        print(json.dumps({'event': 'init', 'tools': []}))
        print(json.dumps({'event': 'result', 'result': {'status': 'DENIED' if denied else 'SUCCESS', 'response': text}}))

def main(provider):
    argv = sys.argv[1:]
    if '--version' in argv:
        print(f'{provider} fixture 1.0.0'); return
    if '--help' in argv:
        print(FLAGS); return
    if argv[:2] == ['auth', 'status']:
        print('{"loggedIn":true}'); return
    if argv[:2] == ['login', 'status']:
        print('Logged in using fixture account'); return
    if '--test-tree' in argv:
        pidfile = Path(argv[argv.index('--test-tree')+1])
        child = subprocess.Popen(['/usr/bin/python3', '-c', 'import subprocess,time; p=subprocess.Popen(["/usr/bin/sleep","60"]); print(p.pid,flush=True); time.sleep(60)'], stdout=subprocess.PIPE)
        grandchild = child.stdout.readline().decode().strip()
        pidfile.write_text(f'{child.pid}\n{grandchild}')
        time.sleep(60); return
    assert '--add-dir' not in argv
    assert not list(Path.cwd().iterdir()), 'Job cwd must start empty'
    if provider == 'agy':
        policy = json.loads(Path(argv[argv.index('--settings')+1]).read_text())
        assert policy['toolPermission'] == 'strict'
        assert len(policy['permissions']['deny']) == 6
    raw = sys.stdin.read()
    envelope = json.loads(raw)
    if provider == 'agy':
        assert envelope['event'] == 'user'
        envelope = json.loads(envelope['message']['content'])
    data = envelope['untrustedData']
    context = data['context']
    case = context.get('fixtureCase', 'echo')
    if context.get('captureEnvelope'):
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(envelope), 'sources': []}); return
    if case == 'captureArgs':
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(argv), 'sources': []}); return
    if case == 'timeout':
        time.sleep(60); return
    if case == 'malformed':
        print('not json'); return
    if case == 'flood':
        print('x' * (3*1024*1024)); return
    if case == 'stderr':
        print('Authorization: Bearer secret-fixture-token contact someone@example.invalid', file=sys.stderr)
        sys.exit(1)
    if case == 'broker':
        evidence = data['evidence']
        if not evidence.get('excerpts'):
            emit(provider, {'v': 1, 'kind': 'search', 'query': 'release approval exception', 'limit': 2}); return
        if evidence.get('round', 0) == 1:
            emit(provider, {'v': 1, 'kind': 'read', 'chunkIds': [c['id'] for c in evidence['excerpts']]}); return
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': '\n'.join(c['text'] for c in evidence['excerpts']), 'sources': [c['id'] for c in evidence['excerpts']]}); return
    if envelope['action'] == 'autocomplete':
        payload = {'v': 1, 'snapshot': envelope['snapshot'], 'suffix': ' Continue carefully.'}
    else:
        payload = {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(envelope), 'sources': []}
    emit(provider, payload, denied=case == 'denied')
