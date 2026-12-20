export function shouldDisableHardwareAcceleration(options: {
  disableGpuEnv: string | undefined;
  isPackagedE2E: boolean;
  platform: NodeJS.Platform;
  waylandDisplay: string | undefined;
}): boolean {
  return (
    options.disableGpuEnv === '1' ||
    options.isPackagedE2E ||
    (options.platform === 'linux' && Boolean(options.waylandDisplay?.trim()))
  );
}

export function shouldDisableVulkanForWayland(options: {
  platform: NodeJS.Platform;
  waylandDisplay: string | undefined;
}): boolean {
  return options.platform === 'linux' && Boolean(options.waylandDisplay?.trim());
}
