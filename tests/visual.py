"""Numerical controls for visual_audit. No rendering or device required."""
from pathlib import Path
import sys

import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from visual_audit import inspect

y, x = np.indices((128, 256))
pattern = np.where((x//3 + y//5) % 2, .22, .96)
surface = np.stack([pattern, .8*pattern, .5*pattern], axis=2)
label = {'name': 'City', 'box': [16, 16, 48, 24], 'marker': [70, 28]}
reference = np.stack([pattern, pattern, .8*pattern], axis=2)


def issues(*args, **kwargs):
    return {r['issue'] for r in inspect(*args, **kwargs)['issues']}


assert not issues(surface, [label], surface, True, ['City'])
assert 'missing label' in issues(surface, expected=['City'])
assert 'overlap' in issues(surface, [label, dict(label, name='Other')])
assert 'covered marker' in issues(surface, [dict(label, marker=[24, 25])])
assert 'detached marker' in issues(surface, [dict(label, marker=[240, 20])])
assert 'unreadable' in issues(np.full_like(surface, .55), [label])
assert 'weak colour' in issues(np.repeat(pattern[..., None], 3, axis=2))
assert 'clipping' in issues(np.ones_like(surface))
assert 'material light' in issues(.45*reference, reference=reference, material=True)
assert 'texture scale' in issues(np.repeat(surface[:, ::8], 8, axis=1), reference=surface, material=True)
patch = np.where((x < 64)[..., None] & (y < 64)[..., None], 0, surface)
assert 'local change' in issues(patch, reference=surface)
assert 'resolution' in issues(surface[:-1], reference=surface)
region = dict(name='River', box=[0, 0, 256, 128], kind='texture')
assert 'repeating texture' in issues(surface, regions=[region])
noise = np.random.default_rng(9).random(surface.shape)
assert 'repeating texture' not in issues(noise, regions=[region])
assert 'repeating texture' not in issues(np.zeros_like(surface), regions=[region])
subject = dict(name='Kart', box=[10, 12, 50, 40], kind='subject', margin=8, minHeight=.25)
assert not issues(surface, regions=[subject])
for box, issue in [([-1, 12, 50, 40], 'cropped subject'), ([2, 12, 50, 40], 'tight framing'),
                   ([10, 12, 50, 20], 'small subject')]:
    assert issue in issues(surface, regions=[dict(subject, box=box)])
print('ok   visual controls')
