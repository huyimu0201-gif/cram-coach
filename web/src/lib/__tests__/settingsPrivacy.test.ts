import { describe, expect, test } from 'bun:test';
import type { SettingsConfig } from '../types';
import {
  canReadScans, changeEmbedding, changedSettings, destination, examSubmission, hasModel, indexOptions, isEmbedding,
  modelProvider, sameEndpoint, validEndpoint,
} from '../../components/preferences/modelPrivacy';

const config: SettingsConfig = {
  current_version: '1.0', codex_path: '', claude_path: '', agy_path: '', doubao_path: '',
  light: 'offline', core: 'local', light_model: '', core_model: '', cache_enabled: true,
  index_provider: '', index_model: '', reasoning_provider: '', reasoning_model: '',
  vision_provider: '', vision_model: '', auxiliary_provider: '', auxiliary_model: '',
  embedding_provider: '', embedding_model: '', base_url: 'https://example.org/v1',
  local_url: 'http://127.0.0.1:11434/v1', timeout: 120, context_limit: 5000,
  vision: true, has_api_key: false,
};

describe('model services and privacy', () => {
  test('roles inherit core, respect explicit overrides, and require an enabled vision route', () => {
    expect(modelProvider(config, 'index')).toBe('local');
    expect(modelProvider(config, 'light')).toBe('offline');
    expect(destination(config, 'vision', 'zh')).toBe(config.local_url);
    expect(destination({ ...config, vision_provider: 'openai' }, 'vision', 'en')).toBe(config.base_url);
    expect(canReadScans(config)).toBe(true);
    expect(canReadScans(null)).toBe(false);
    expect(canReadScans({ ...config, vision: false })).toBe(false);
    expect(canReadScans({ ...config, vision_provider: 'offline' })).toBe(false);
    expect(canReadScans({ ...config, core: 'offline' })).toBe(false);
  });

  test('disabling core leaves independent providers usable; offline overrides take precedence', () => {
    const roles = {
      ...config, core: 'offline', reasoning_provider: 'local', index_provider: 'openai', vision_provider: 'local',
    };
    expect(hasModel(roles, 'core')).toBe(false);
    expect(hasModel(roles, 'reasoning')).toBe(true);
    expect(hasModel(roles, 'index')).toBe(true);
    expect(canReadScans(roles)).toBe(true);
    expect(hasModel({ ...config, reasoning_provider: 'offline' }, 'reasoning')).toBe(false);
    expect(hasModel({ ...config, index_provider: 'offline' }, 'index')).toBe(false);
    expect(hasModel(null, 'light')).toBe(false);
  });

  test('exam recognition, primary grading and a second grader use independent opt-ins', () => {
    const local = { tier: 'local', dual_grade: false, text_only: true };
    expect(examSubmission(null, 'core', true, true)).toEqual(local);
    expect(examSubmission(config, 'local', true, false)).toEqual(local);
    expect(examSubmission(config, 'local', true, true)).toEqual({ ...local, text_only: false });
    expect(examSubmission(config, 'light', true, false)).toEqual(local);
    expect(examSubmission(config, 'core', true, false)).toEqual({ tier: 'core', dual_grade: true, text_only: true });
    const limited = { ...config, light: 'local', vision: false, auxiliary_provider: 'offline', reasoning_provider: 'offline' };
    expect(examSubmission(limited, 'core', true, true)).toEqual(local);
    expect(examSubmission(limited, 'light', true, true)).toEqual({ ...local, tier: 'light' });
  });

  test('auto-discovery is loopback-only and HTTPS never implies local', () => {
    for (const url of ['http://127.0.0.1:11434/v1', 'http://localhost:9000', 'https://[::1]/v1']) {
      expect(validEndpoint(url, true)).toBe(true);
    }
    for (const url of ['https://example.org/v1', 'https://localhost.example.org', 'http://127.1']) {
      expect(validEndpoint(url, true)).toBe(false);
    }
    for (const url of ['http://example.org/v1', 'https://a@localhost', 'https://example.org/?key', 'http://localhost:0', 'file:///local']) {
      expect(validEndpoint(url)).toBe(false);
    }
    expect(validEndpoint(config.base_url)).toBe(true);
    expect(sameEndpoint(config.base_url + '/', config.base_url)).toBe(true);
    expect(sameEndpoint(config.base_url, config.base_url + '/other')).toBe(false);
  });

  test('changing embedding routes forgets the previous model and leaves chat intact', () => {
    const local = { ...config, embedding_model: 'nomic-embed-text' };
    const remote = changeEmbedding(local, 'openai');
    expect(changedSettings(local, remote)).toEqual({ embedding_provider: 'openai', embedding_model: '' });
    expect(remote.core).toBe('local');
    expect(isEmbedding(local.embedding_model)).toBe(true);
    expect(isEmbedding('BAAI/bge-small-en')).toBe(true);
    expect(isEmbedding('llama3.2')).toBe(false);
  });

  test('save carries only edited writable options, preserving deliberate false and empty values', () => {
    const draft = { ...config, current_version: '2', has_api_key: true, cache_enabled: false, api_key: 'never-forward' };
    expect(changedSettings(config, draft)).toEqual({ cache_enabled: false });
    expect(changedSettings({ ...config, index_provider: 'local' }, config)).toEqual({ index_provider: '' });
  });
});

describe('one-shot image consent', () => {
  test('sends an explicit false in AI mode too, disabling backend implicit public scans', () => {
    for (const task of ['ingest', 'sync', 'index'] as const) {
      expect(indexOptions(task, 'ai', false)).toEqual({ index_mode: 'ai', offline: false, recognize_scans: false });
      expect(indexOptions(task, 'auto', false)).toEqual({ index_mode: 'auto', offline: true, recognize_scans: false });
      expect(indexOptions(task, 'directory', true)).toEqual({ index_mode: 'directory', offline: false, recognize_scans: true });
    }
  });

  test('marked imports cannot reuse public scan consent, and paper splitting does not opt into AI indexing', () => {
    expect(indexOptions('ingest', 'auto', true, true)).toEqual({ index_mode: 'auto', offline: true, recognize_scans: false });
    expect(indexOptions('paper_split', 'ai', false)).toEqual({ index_mode: 'auto', offline: true, recognize_scans: false });
    expect(indexOptions('paper_split', 'ai', true)).toEqual({ index_mode: 'auto', offline: false, recognize_scans: true });
  });
});
