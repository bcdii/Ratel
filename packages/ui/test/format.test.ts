import { describe, expect, it } from 'vitest';
import { examplePath, segments } from '../src/format.js';

describe('segments', () => {
  it('splits POSIX paths', () => {
    expect(segments('/home/me/app')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'me', path: '/home/me' },
      { label: 'app', path: '/home/me/app' },
    ]);
    expect(segments('/')).toEqual([{ label: '/', path: '/' }]);
  });

  it('splits Windows paths, keeping the drive as the root', () => {
    expect(segments('C:\\Users\\me\\app')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'me', path: 'C:\\Users\\me' },
      { label: 'app', path: 'C:\\Users\\me\\app' },
    ]);
    expect(segments('d:\\')).toEqual([{ label: 'D:', path: 'D:\\' }]);
  });
});

describe('examplePath', () => {
  it('follows the style of the home folder', () => {
    expect(examplePath('C:\\Users\\me')).toBe('C:\\Users\\me\\projects\\my-app');
    expect(examplePath('/home/me/')).toBe('/home/me/projects/my-app');
  });
});
