// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { toContainerCoords } from '@/lib/selectionCoords';

describe('toContainerCoords', () => {
  it('减去根元素原点，得到容器坐标', () => {
    const coords = toContainerCoords(
      { left: 1000, top: 500, bottom: 520, width: 200 },
      { left: 400, top: 90 },
    );
    expect(coords).toEqual({ x: 700, y: 410, yBottom: 430 });
  });

  it('根元素在视口原点时，坐标等于视口坐标', () => {
    const coords = toContainerCoords(
      { left: 100, top: 200, bottom: 230, width: 40 },
      { left: 0, top: 0 },
    );
    expect(coords).toEqual({ x: 120, y: 200, yBottom: 230 });
  });
});
