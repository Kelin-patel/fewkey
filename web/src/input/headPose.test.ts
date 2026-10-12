import { describe, expect, it } from 'vitest';
import { poseFromMatrix } from './headPose.ts';

/**
 * Column-major 4×4 with R = Ry(yaw)·Rx(pitchDown)·Rz(roll), uniform scale s and translation t —
 * the convention in docs/research/mediapipe-head.md §4.
 */
function synth(
  yawDeg: number,
  pitchDownDeg: number,
  rollDeg: number,
  s = 1,
  t: [number, number, number] = [1, 2, -60],
): number[] {
  const r = Math.PI / 180;
  const [y, p, z] = [yawDeg * r, pitchDownDeg * r, rollDeg * r];
  const Ry = [
    [Math.cos(y), 0, Math.sin(y)],
    [0, 1, 0],
    [-Math.sin(y), 0, Math.cos(y)],
  ];
  const Rx = [
    [1, 0, 0],
    [0, Math.cos(p), -Math.sin(p)],
    [0, Math.sin(p), Math.cos(p)],
  ];
  const Rz = [
    [Math.cos(z), -Math.sin(z), 0],
    [Math.sin(z), Math.cos(z), 0],
    [0, 0, 1],
  ];
  const mul = (A: number[][], B: number[][]) =>
    A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const R = mul(mul(Ry, Rx), Rz);
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 3; c++) for (let row = 0; row < 3; row++) out[c * 4 + row] = s * R[row][c];
  out[12] = t[0];
  out[13] = t[1];
  out[14] = t[2];
  out[15] = 1;
  return out;
}

describe('poseFromMatrix', () => {
  it("matches MediaPipe's portrait test data (portrait_expected_face_geometry.pbtxt)", () => {
    const packed = [
      0.99953, 0.01716, -0.03716, 0, -0.01295, 0.99377, 0.11071, 0, 0.03882, -0.11013, 0.99316, 0, -0.369, 22.758,
      -65.766, 1,
    ];
    const p = poseFromMatrix(packed);
    expect(p.yawDeg).toBeCloseTo(2.24, 1);
    expect(p.pitchUpDeg).toBeCloseTo(-6.32, 1);
    expect(p.rollDeg).toBeCloseTo(0.99, 1);
    expect(p.scale).toBeCloseTo(1, 3);
    expect(p.t).toEqual([-0.369, 22.758, -65.766]);
  });

  it.each([
    [20, 0, 0],
    [0, 10, 0],
    [-15, -8, 5],
    [30, 20, -10],
  ])('round-trips yaw %d°, pitchDown %d°, roll %d°', (yaw, pitchDown, roll) => {
    const p = poseFromMatrix(synth(yaw, pitchDown, roll));
    expect(p.yawDeg).toBeCloseTo(yaw, 9);
    expect(p.pitchUpDeg).toBeCloseTo(-pitchDown, 9);
    expect(p.rollDeg).toBeCloseTo(roll, 9);
  });

  it('is invariant to the uniform scale and reports it', () => {
    const p = poseFromMatrix(synth(12, -7, 3, 1.37));
    expect(p.scale).toBeCloseTo(1.37, 12);
    expect(p.yawDeg).toBeCloseTo(12, 9);
    expect(p.pitchUpDeg).toBeCloseTo(7, 9);
    expect(p.rollDeg).toBeCloseTo(3, 9);
  });

  it('keeps roll out of the pointing angles', () => {
    const a = poseFromMatrix(synth(10, -5, 0));
    const b = poseFromMatrix(synth(10, -5, 25));
    expect(b.yawDeg).toBeCloseTo(a.yawDeg, 9);
    expect(b.pitchUpDeg).toBeCloseTo(a.pitchUpDeg, 9);
  });

  it('reads the matrix column-major (translation in data[12..14])', () => {
    expect(poseFromMatrix(synth(0, 0, 0, 1, [3, -4, -55])).t).toEqual([3, -4, -55]);
  });

  it('rejects short input', () => {
    expect(() => poseFromMatrix([1, 0, 0])).toThrow(/16 values/);
  });
});
