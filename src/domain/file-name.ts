const MAX_FILENAME_BASE_LENGTH = 70;

/** Sanitizes a chart title or filename into FlowCharticus_<title>.json. */
export function sanitizeFileName(filename: string): string {
  const withoutExt = filename.replace(/\.json$/i, '');
  const withoutPrefix = withoutExt.replace(/^FlowCharticus_/i, '');
  const cleaned = withoutPrefix.replace(/[^a-z0-9_-]+/gi, '_').slice(0, MAX_FILENAME_BASE_LENGTH);
  const base = /^_*$/.test(cleaned) ? 'Flowchart' : cleaned;
  return `FlowCharticus_${base}.json`;
}
