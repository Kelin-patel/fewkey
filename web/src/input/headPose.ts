/**
 * Head pose from MediaPipe FaceLandmarker's facial transformation matrix
 * (docs/research/mediapipe-head.md §3–4, checked against MediaPipe's own test data).
 *
 * Conventions of the matrix (`result.facialTransformationMatrixes[0].data`):
 *  - 16 floats, COLUMN-MAJOR: element (row r, col c) is data[c*4 + r]; translation is data[12..14].
 *  - M = [s·R | t] maps the canonical face model (cm) into the camera frame: right-handed,
 *    camera at the origin looking down −Z, +X = right side of the RAW (unmirrored) image, +Y = up.
 *  - Face frame: +X = the subject's own left, +Y = up, +Z = out of the face (towards the camera).
 *
 * For pointing we use the forward (nose) vector f = R·(0,0,1) = column 2 / s. It needs no Euler
 * decomposition and roll does not leak into it.
 */

export interface HeadPose {
  /** + = nose turned towards camera +X = the subject's OWN LEFT (degrees). */
  yawDeg: number;
  /** + = nose up (degrees). */
  pitchUpDeg: number;
  /** Rotation about the forward axis for R = Ry(yaw)·Rx(pitchDown)·Rz(roll) (degrees). */
  rollDeg: number;
  /** Uniform scale of the matrix (≈ 1). */
  scale: number;
  /** Translation of the face origin in the camera frame, cm (z < 0: in front of the camera). */
  t: [number, number, number];
}

const RAD_TO_DEG = 180 / Math.PI;

/** Pose from a column-major 4×4 facial transformation matrix. */
export function poseFromMatrix(data: ArrayLike<number>): HeadPose {
  if (data.length < 16) throw new Error(`poseFromMatrix: expected 16 values, got ${data.length}`);
  const at = (r: number, c: number) => data[c * 4 + r];
  const s = Math.hypot(at(0, 0), at(1, 0), at(2, 0));
  const fx = at(0, 2) / s;
  const fy = at(1, 2) / s;
  const fz = at(2, 2) / s;
  return {
    yawDeg: Math.atan2(fx, fz) * RAD_TO_DEG,
    pitchUpDeg: Math.asin(Math.min(1, Math.max(-1, fy))) * RAD_TO_DEG,
    rollDeg: Math.atan2(at(1, 0) / s, at(1, 1) / s) * RAD_TO_DEG,
    scale: s,
    t: [at(0, 3), at(1, 3), at(2, 3)],
  };
}
