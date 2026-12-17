export function formatApiError(status: number, body: string, method?: string): string {
  let message = body;
  try {
    const deletionConflict = method === 'DELETE' && status === 409;
    const payload = JSON.parse(body) as { detail?: unknown };
    const detail = payload.detail ?? (deletionConflict ? payload : undefined);
    if (typeof detail === 'string') {
      if (deletionConflict && detail) return detail.slice(0, 1000);
      message = detail;
    } else if (Array.isArray(detail)) {
      message = detail.map((item) => typeof item?.msg === 'string' ? item.msg : '')
        .filter(Boolean).join('; ') || '请求校验失败';
    } else if (detail && typeof detail === 'object') {
      const code = 'code' in detail && typeof detail.code === 'string' ? detail.code : '';
      const reason = 'message' in detail && typeof detail.message === 'string' ? detail.message : '';
      if (deletionConflict && code === 'conversation_busy' && reason) return reason.slice(0, 1000);
      message = [code, reason].filter(Boolean).join(': ') || '请求失败';
    }
  } catch {
    // A proxy may return plain text or HTML instead of the API error envelope.
  }
  return `Request failed: ${status} ${message.slice(0, 1000)}`;
}
