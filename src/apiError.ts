// Authentication can fail before the cleanup handler returns its own diagnostic.
export function cleanupErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ('status' in error) {
    if (error.status === 401) return '未登录或登录已失效（HTTP 401），请重新登录项目所属账号后重试。';
    if (error.status === 403) return '当前账号权限不足（HTTP 403），请确认项目访问权限或联系管理员授权后重试。';
    if (error.status === 409) return error.message.replace(/^Request failed: 409 /, '');
  }
  return error.message;
}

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
