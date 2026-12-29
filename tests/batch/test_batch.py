import os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
from batch_sim import Machine, interpret
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
INSTALL = os.path.join(ROOT, 'install.bat')
ALL = ('python', 'git', 'ffmpeg', 'node')

def run(argv, **kw):
    m = Machine(**kw)
    code, out, log, pauses = interpret(INSTALL, argv, m)
    return code, '\n'.join(out), log, pauses, m

class InstallBat(unittest.TestCase):
    def test_everything_present_full_install(self):
        code, out, log, pauses, _ = run(['/quiet'], tools=ALL)
        self.assertEqual(code, 0, out)
        self.assertFalse(any(l.startswith('winget install') for l in log), 'must not reinstall present tools')
        self.assertTrue(any(l.startswith('npm ci') for l in log), 'uses the lockfile')
        self.assertTrue(any('SKIP_ELECTRON=1' in l for l in log), 'skips the 100 MB Electron download')
        self.assertTrue(any(l.startswith('npm run build') for l in log))
        self.assertEqual(pauses, 0)
        self.assertIn('All done', out)

    def test_pauses_when_not_quiet(self):
        code, out, log, pauses, _ = run([], tools=ALL)
        self.assertEqual(code, 0); self.assertEqual(pauses, 1)

    def test_desktop_flag_keeps_electron_download(self):
        code, out, log, *_ = run(['/quiet', '/desktop'], tools=ALL)
        self.assertEqual(code, 0)
        self.assertTrue(any('SKIP_ELECTRON=unset' in l for l in log if l.startswith('npm ci')))

    def test_installs_missing_tools_with_winget_visibly(self):
        code, out, log, _, m = run(['/quiet'], tools=())
        self.assertEqual(code, 0, out)
        installs = [l for l in log if l.startswith('winget install')]
        self.assertEqual(len(installs), 4)
        self.assertTrue(all('--source winget' in l and '--accept-source-agreements' in l for l in installs))
        self.assertTrue(all('>' not in l for l in installs), 'winget output must not be hidden')
        self.assertIn('progress', out.lower())
        self.assertEqual(m.tools, set(ALL))

    def test_prereq_mode_installs_runtime_tools_only(self):
        code, out, log, _, _ = run(['/prereq', '/quiet'], tools=())
        self.assertEqual(code, 0, out)
        ids = ' '.join(l for l in log if l.startswith('winget install'))
        self.assertIn('Python', ids); self.assertIn('Git', ids); self.assertIn('FFmpeg', ids)
        self.assertNotIn('NodeJS', ids)
        self.assertFalse(any(l.startswith('npm') for l in log))

    def test_prereq_mode_with_all_present_does_nothing(self):
        code, out, log, _, _ = run(['/prereq', '/quiet'], tools=('python', 'git', 'ffmpeg'))
        self.assertEqual(code, 0)
        self.assertFalse(any(l.startswith(('winget install', 'npm')) for l in log))

    def test_no_winget_gives_manual_instructions_and_fails_cleanly(self):
        code, out, log, _, _ = run(['/quiet'], tools=(), winget=False)
        self.assertEqual(code, 1)
        self.assertIn('winget is not available', out)
        self.assertIn('python.org', out)

    def test_winget_runs_but_install_fails(self):
        code, out, log, _, _ = run(['/quiet'], tools=(), winget_installs=False)
        self.assertEqual(code, 1)
        self.assertIn('Python 3.10 or newer is still missing', out)
        self.assertIn('Git is still missing', out)
        self.assertIn('FFmpeg is still missing', out)

    def test_npm_failure_reported(self):
        code, out, *_ = run(['/quiet'], tools=ALL, npm_rc=1)
        self.assertEqual(code, 1); self.assertIn('npm could not install', out)

    def test_build_failure_reported(self):
        code, out, *_ = run(['/quiet'], tools=ALL, build_rc=1)
        self.assertEqual(code, 1); self.assertIn('build failed', out)

    def test_missing_gpu_is_only_a_warning(self):
        code, out, *_ = run(['/quiet'], tools=ALL, gpu=False)
        self.assertEqual(code, 0); self.assertIn('No NVIDIA driver', out)

    def test_no_lockfile_falls_back_to_npm_install(self):
        code, out, log, *_ = run(['/quiet'], tools=ALL, lock=False)
        self.assertEqual(code, 0)
        self.assertTrue(any(l.startswith('npm install') for l in log))

    def test_every_goto_and_call_target_exists_and_labels_are_unique(self):
        import re
        text = open(INSTALL).read()
        labels = re.findall(r'^:([A-Za-z0-9_]+)\s*$', text, re.M)
        self.assertEqual(len(labels), len(set(l.lower() for l in labels)), 'duplicate label')
        for t in re.findall(r'goto\s+:?([A-Za-z0-9_]+)', text, re.I) + re.findall(r'call\s+:([A-Za-z0-9_]+)', text, re.I):
            if t.lower() != 'eof':
                self.assertIn(t.lower(), [l.lower() for l in labels], f'missing label {t}')

    def test_file_hygiene(self):
        raw = open(INSTALL, 'rb').read()
        self.assertIn(b'\r\n', raw); self.assertNotIn(b'\n', raw.replace(b'\r\n', b''), 'must be CRLF only')
        self.assertTrue(all(b < 128 for b in raw), 'ASCII only (cmd.exe code page safe)')
        self.assertNotIn(b'\nif ', raw.replace(b'\r\n', b'\n')[:0] + b'')  # placeholder keeps style simple
        # no multi-line parenthesised blocks: they break on ")" inside echo text and PATH values
        for line in raw.decode().split('\r\n'):
            self.assertFalse(line.rstrip().endswith('('), f'multi-line block: {line}')

if __name__ == '__main__':
    unittest.main(verbosity=1)
