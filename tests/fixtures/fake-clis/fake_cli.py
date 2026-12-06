"""Deterministic CLI wire fixtures. No network and no real credentials."""
import json
from pathlib import Path
import sys
import subprocess
import time
import os

FLAGS = '--output-format --tools --strict-mcp-config --permission-mode --disable-slash-commands --no-session-persistence --setting-sources --disable --sandbox --ephemeral --output-schema --ignore-user-config --ignore-rules --input-format --settings --print-timeout --disable-hooks --disable-plugins --disable-mcp --effort --model --restricted --safe-mode --autocompact'

def emit(provider, payload, denied=False, usage=None):
    text = json.dumps(payload)
    if provider == 'claude':
        print(json.dumps({'type': 'result', 'subtype': 'error' if denied else 'success', 'is_error': denied, 'result': text, 'tools': [], 'mcp_servers': [], 'num_turns': 1, 'usage': usage}))
    elif provider == 'codex':
        print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}))
        print(json.dumps({'type': 'turn.failed' if denied else 'turn.completed', 'usage': usage}))
    else:
        print(json.dumps({'event': 'init', 'tools': []}))
        print(json.dumps({'event': 'result', 'result': {'status': 'DENIED' if denied else 'SUCCESS', 'response': text, 'usage': usage}}))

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
    if envelope['action'] == 'probe':
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': 'DOCPILOT_READY', 'sources': []}); return
    if envelope['action'] == 'compact':
        entries = data['conversation']
        if any('FAIL_COMPACTION' in e.get('instruction', '') for e in entries):
            emit(provider, {}, denied=True); return
        summary = (data.get('previousSummary') or '') + '\n' + '\n'.join(e.get('instruction', '')[:80] if e['kind'] == 'turn' else json.dumps(e['decision']) for e in entries)
        emit(provider, {'v': 1, 'snapshot': 'compaction', 'text': summary, 'sources': []}); return
    context = data['context']
    case = context.get('fixtureCase', 'echo')
    if case == 'contextEnvironment':
        values = {key: os.environ.get(key) for key in ('AGY_CLI_AUTO_COMPACT_OVERRIDE', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW')}
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(values), 'sources': []}); return
    if case in ('overflowOnce', 'alwaysOverflow') and (case == 'alwaysOverflow' or not context.get('agentSession', {}).get('summary')):
        if provider == 'codex':
            print(json.dumps({'type': 'turn.failed', 'error': {'message': 'context_length_exceeded'}}))
        elif provider == 'claude':
            print(json.dumps({'type': 'result', 'is_error': True, 'subtype': 'error', 'message': 'prompt is too long'}))
        else:
            print(json.dumps({'event': 'result', 'result': {'status': 'ERROR', 'message': 'input is too long'}}))
        return
    if case in ('overflowOnce', 'alwaysOverflow'): case = 'session'
    if case == 'session':
        session = context.get('agentSession', {})
        result = {'ids': [e['id'] for e in session.get('entries', [])], 'decisions': [e['decision'] for e in session.get('entries', []) if e['kind'] == 'decision'], 'summary': session.get('summary'), 'document': context.get('fullDocument'), 'args': argv}
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(result), 'sources': []}); return
    if context.get('captureEnvelope'):
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(envelope), 'sources': []}); return
    if case == 'brokerObserved':
        emit(provider, {'v': 1, 'kind': 'search', 'query': 'release approval', 'limit': 1}, usage={'input_tokens': 100, 'output_tokens': 10, 'context_window': 32768}); return
    if case == 'captureArgs':
        emit(provider, {'v': 1, 'snapshot': envelope['snapshot'], 'text': json.dumps(argv), 'sources': []}); return
    if case == 'timeout':
        time.sleep(60); return
    if case == 'malformed':
        print('not json'); return
    if case == 'flood':
        print('x' * (3*1024*1024)); return
    if case == 'stderr':
        print('Private diagnostic: secret-fixture-token contact someone@example.invalid', file=sys.stderr)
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
