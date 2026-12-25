import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ALL_WEB_ASSETS, COVER_ASSETS, extractQrPath, LENS_ASSETS } from '../assets';
import { parseSourceBodySegments } from '../codeHighlight';
import { getCourseCover } from '../utils';

describe('v5.0 Flagship Design Assets & Helpers', () => {
  it('references all 37 WebP files matching asset-manifest.json 1:1', () => {
    const manifestPath = resolve(import.meta.dir, '../../../public/assets/asset-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const manifestFiles = Object.keys(manifest).sort();
    const catalogFiles = ALL_WEB_ASSETS.map((p) => p.replace('/assets/', '')).sort();
    expect(ALL_WEB_ASSETS.length).toBe(37);
    expect(new Set(ALL_WEB_ASSETS).size).toBe(37);
    expect(catalogFiles).toEqual(manifestFiles);
  });

  it('maps representative courses to all 8 covers accurately', () => {
    expect(getCourseCover({ name: 'Sentinel', template: 'cybersec_ops' })).toBe(COVER_ASSETS.cybersec);
    expect(getCourseCover({ name: 'Atlas', template: 'stem_formula' })).toBe(COVER_ASSETS.mathPhys);
    expect(getCourseCover({ name: 'Harbor', template: 'domain_anchor' })).toBe(COVER_ASSETS.lawEcon);
    expect(getCourseCover({ name: 'Biology 101', template: 'stem_formula' })).toBe(COVER_ASSETS.medBio);
    expect(getCourseCover({ name: 'Algorithms', template: 'stem_formula' })).toBe(COVER_ASSETS.cs);
    expect(getCourseCover({ name: 'World History', template: 'domain_anchor' })).toBe(COVER_ASSETS.humanities);
    expect(getCourseCover({ name: 'General Lab', template: 'stem_formula' })).toBe(COVER_ASSETS.stem);
    expect(getCourseCover({ name: 'Atlas', template: 'stem_formula' }, true)).toBe(COVER_ASSETS.sprint);
  });

  it('maps all 10 builtin lens IDs to 10 distinct lens WebPs', () => {
    const expectedIds = [
      'explain_twice',
      'socratic_probe',
      'devil_debate',
      'first_principles',
      'steelman_compare',
      'expert_panel',
      'reverse_engineer',
      'premortem',
      'borrow_solutions',
      'zpd_daily',
    ];
    expect(Object.keys(LENS_ASSETS).sort()).toEqual(expectedIds.sort());
    expect(new Set(Object.values(LENS_ASSETS)).size).toBe(10);
  });

  it('extractQrPath extracts safe SVG path data and rejects injected content', () => {
    const valid = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33"><rect width="33" height="33" fill="white"/><path d="M4 4h1v1h-1zM5 4h1v1h-1z"/></svg>';
    expect(extractQrPath(valid)).toBe('M4 4h1v1h-1zM5 4h1v1h-1z');
    expect(extractQrPath('<svg><path d="javascript:alert(1)"/></svg>')).toBeNull();
    expect(extractQrPath('<script>alert(1)</script>')).toBeNull();
    expect(extractQrPath('')).toBeNull();
  });

  it('parseSourceBodySegments splits supported fenced blocks and keeps prose/unknown fences intact', () => {
    const body = [
      '阅读公告栏请求：',
      '```http',
      'GET /guide HTTP/1.1',
      'Host: bulletin.example',
      '```',
      '补充说明',
      '```unknownlang',
      'raw content',
      '```',
      '```python',
      'summary = {"record_count": len(records)}',
      '```',
    ].join('\n');
    expect(parseSourceBodySegments(body)).toEqual([
      { kind: 'text', text: '阅读公告栏请求：' },
      { kind: 'code', language: 'http', source: 'GET /guide HTTP/1.1\nHost: bulletin.example' },
      { kind: 'text', text: '补充说明\n```unknownlang\nraw content\n```' },
      { kind: 'code', language: 'python', source: 'summary = {"record_count": len(records)}' },
    ]);
  });
});
