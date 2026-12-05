// The web scan route accepts scorecard text. Loading Expo Camera here also starts
// its QR-code worker and downloads a script that this route never uses.
export function CameraView() {
  return null;
}

export function useCameraPermissions() {
  return [null, undefined] as const;
}
