"""Deterministic CLI wire fixtures. No network and no real credentials."""
import json
from pathlib import Path
import sys
import subprocess
import time
import os

FLAGS = '--output-format --tools --strict-mcp-config --permission-mode --disable-slash-commands --no-session-persistence --setting-sources --disable --sandbox --ephemeral --output-schema --ignore-user-config --ignore-rules --input-format --settings --print-timeout --disable-hooks --disable-plugins --disable-mcp --effort --model --restricted --safe-mode --autocompact --mode --no-session --no-tools --no-extensions --no-skills --no-prompt-templates --no-context-files --system-prompt --append-system-prompt --no-mcp --no-themes --no-approve --offline --thinking'
PI_ISOLATION = ['--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp', '--no-approve']

# Pi repeats the prompt on stdout; the fixture does the same so DocPilot's echo filter is exercised.
PI_PROMPT = {'text': ''}

def pi_events(message, prompt=None):
    prompt = PI_PROMPT['text'] if prompt is None else prompt
    user = {'role': 'user', 'content': [{'type': 'text', 'text': prompt}], 'timestamp': 1}
    system = {'role': 'system', 'content': '', 'sections': {'preamble': 'fixture'}}
    events = [{'type': 'session', 'version': 3, 'id': 'fixture', 'cwd': str(Path.cwd())}, {'type': 'agent_start'}, {'type': 'turn_start'}]
    for kind in ('message_start', 'message_end'):
        events += [{'type': kind, 'message': system}]
    for kind in ('message_start', 'message_end'):
        events += [{'type': kind, 'message': user}]
    events += [{'type': 'message_end', 'message': message}, {'type': 'turn_end', 'message': message, 'toolResults': []}, {'type': 'agent_end', 'messages': [system, user, message], 'willRetry': False}, {'type': 'agent_settled', 'aborted': False}]
    for event in events:
        print(json.dumps(event, separators=(',', ':')))

def pi_message(text='', stop='stop', error=None, usage=None, content=None):
    message = {'role': 'assistant', 'content': content if content is not None else [{'type': 'text', 'text': text}], 'provider': 'fixture', 'model': 'fixture', 'usage': usage or {'input': 0, 'output': 0, 'cacheRead': 0, 'cacheWrite': 0, 'totalTokens': 0}, 'stopReason': stop}
    if error:
        message['errorMessage'] = error
    return message

def emit(provider, payload, denied=False, usage=None):
    text = json.dumps(payload)
    if provider == 'claude':
        print(json.dumps({'type': 'result', 'subtype': 'error' if denied else 'success', 'is_error': denied, 'result': text, 'tools': [], 'mcp_servers': [], 'num_turns': 1, 'usage': usage}))
    elif provider == 'codex':
        print(json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}))
        print(json.dumps({'type': 'turn.failed' if denied else 'turn.completed', 'usage': usage}))
    elif provider == 'pi':
        pi_usage = usage and {'input': usage['input_tokens'], 'output': usage['output_tokens'], 'cacheRead': 0, 'cacheWrite': 0}
        pi_events(pi_message(text, stop='error' if denied else 'stop', error='fixture denied' if denied else None, usage=pi_usage))
    else:
        print(json.dumps({'event': 'init', 'tools': []}))
        print(json.dumps({'event': 'result', 'result': {'status': 'DENIED' if denied else 'SUCCESS', 'response': text, 'usage': usage}}))

DOCPILOT_PROMPT = 'You are the writing assistant inside DocPilot.'
CODEX_PROMPT_SWITCHES = ['include_permissions_instructions=false', 'include_apps_instructions=false', 'include_collaboration_mode_instructions=false', 'include_environment_context=false', 'skills.bundled.enabled=false', 'agents.enabled=false']

def assert_private_codex_home():
    """Require the linked sign-in, or the inert private sign-in used by Windows tests."""
    home = Path(os.environ['CODEX_HOME'])
    assert home.name == 'codex-home' and os.environ['HOME'] == str(home), (home, os.environ['HOME'])
    auth = home / 'auth.json'
    assert auth.is_symlink() or (
        sys.platform == 'win32' and auth.is_file() and auth.read_text() == '{"fixture":true}'
    )
    assert not (home / 'AGENTS.md').exists() and not (home / 'AGENTS.override.md').exists()

def assert_codex_prompt_only(argv):
    overrides = [argv[i+1] for i, arg in enumerate(argv) if arg == '-c']
    assert all(switch in overrides for switch in CODEX_PROMPT_SWITCHES), overrides
    [instructions] = [o.split('=', 1)[1] for o in overrides if o.startswith('model_instructions_file=')]
    assert Path(json.loads(instructions)).read_text().startswith(DOCPILOT_PROMPT)
    disabled = [argv[i+1] for i, arg in enumerate(argv) if arg == '--disable']
    assert {'apps', 'multi_agent', 'hooks', 'plugins', 'shell_tool', 'unified_exec'} <= set(disabled), disabled

def main(provider):
    argv = sys.argv[1:]
    if '--version' in argv:
        print(f'{provider} fixture 1.0.0'); return
    if '--help' in argv:
        print(FLAGS); return
    if provider == 'codex':
        assert_private_codex_home()
    if argv[:2] == ['auth', 'status']:
        print('{"loggedIn":true}'); return
    if argv[:2] == ['login', 'status']:
        print('Logged in using fixture account'); return
    if provider == 'pi' and '--list-models' in argv:
        assert '--no-extensions' in argv and '--offline' in argv, argv
        print('provider     model      context  max-out  thinking  images')
        print('fixture-ok   model-a    1M       128K     yes       yes')
        print('fixture-ok   model-b    1M       128K     yes       yes')
        print('fixture-bad  model-c    200K     64K      yes       no')
        return
    if provider == 'pi' and argv[:2] == ['auth', 'check']:
        assert '--credentials' not in argv and '--json' in argv, argv
        name = argv[argv.index('--provider')+1]
        if name == 'fixture-ok':
            print(json.dumps({'status': 'ready', 'provider': name, 'authType': 'oauth'})); return
        print(json.dumps({'status': 'invalid', 'provider': name, 'reason': 'invalid_state'})); sys.exit(2)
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
    if provider == 'claude':
        assert argv[argv.index('--system-prompt')+1].startswith(DOCPILOT_PROMPT), argv
    if provider == 'codex':
        assert_codex_prompt_only(argv)
    if provider == 'pi':
        assert all(flag in argv for flag in PI_ISOLATION), argv
        assert argv[argv.index('--mode')+1] == 'json'
        assert 'DocPilot' in argv[argv.index('--system-prompt')+1]
        assert argv[argv.index('--append-system-prompt')+1]
    raw = sys.stdin.read()
    PI_PROMPT['text'] = raw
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
        elif provider == 'pi':
            pi_events(pi_message(stop='error', error='400 prompt is too long: 1200000 tokens > 1000000 maximum'))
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
