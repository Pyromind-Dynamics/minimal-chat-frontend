import { useEffect, useRef, useState } from 'react';
import { ProductApiError, type RequestOptions } from '../api';
import { savedModel, type ModelChoice, type ModelSettings, type ProductClient } from '../productClient';

function validGateway(value: string) {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return /^https?:\/\//i.test(value) && !/[\\?#\s]/.test(value)
      && !url.username && !url.password && url.port !== '0'
      && (url.protocol === 'https:' || (url.protocol === 'http:' && local));
  } catch {
    return false;
  }
}

function problem(error: unknown) {
  if (error instanceof ProductApiError) {
    if (error.status === 401) return '请先在「连接设置」中登录，再打开模型设置。';

    if (error.status === 422) return '请检查模型名和网关地址，并确认密钥与该网关匹配。';
  }
  return error instanceof Error ? error.message : '暂时无法读取模型配置，请稍后重试。';
}

interface Props {
  client: ProductClient;
  options: RequestOptions;
  preferenceKey: string;
  disabled: boolean;
  onSaved: (text: string) => void;
}

export function ModelSettingsButton({client, options, preferenceKey, disabled, onSaved}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<ModelSettings>();
  const [draft, setDraft] = useState<ModelChoice>({ model: '', base_url: '' });
  const [manual, setManual] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function open() {
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setSettings(undefined);
    setApiKey('');
    dialog.current?.showModal();
    try {
      const data = await client.modelSettings(options, controller.signal);
      if (controller.signal.aborted) return;
      const choice = savedModel(preferenceKey) ?? data.default;
      setManual(!!choice.base_url && !data.gateways.includes(choice.base_url));
      setDraft(choice);
      setSettings(data);
    } catch (failure) {
      if (!controller.signal.aborted) setError(problem(failure));
    }
  }

  const address = draft.base_url.trim();
  const normalized = address.replace(/\/+$/, '');
  const hasDefaultKey = settings?.gateways.includes(normalized) && !settings.requires_api_key?.includes(normalized);
  const needsKey = !draft.key_ref && !hasDefaultKey;
  const invalid = manual && !!address && !validGateway(address);

  function changeGateway(base_url: string) {
    setDraft({model: draft.model, base_url});
    setApiKey('');
    setError('');
  }

  async function save() {
    if (!settings || saving || !address || invalid || (needsKey && !apiKey.trim())) return;
    const selected = { ...draft, model: draft.model.trim(), base_url: address };
    setError('');
    setSaving(true);
    try {
      const choice = await client.prepareModel(selected, options, apiKey.trim());
      if (!choice.key_ref && choice.model === settings.default.model && choice.base_url === settings.default.base_url) {
        localStorage.removeItem(preferenceKey);
      } else {
        localStorage.setItem(preferenceKey, JSON.stringify({
          model: choice.model, base_url: choice.base_url, key_ref: choice.key_ref,
        }));
      }
      dialog.current?.close();
      onSaved(`新会话将使用 ${choice.model}，已有会话不变。`);
    } catch (failure) {
      setError(problem(failure));
    } finally { setSaving(false); }
  }

  const field = 'mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-mono text-sm font-normal text-slate-900 focus:border-blue-600 focus:outline-2 focus:outline-blue-100';
  return <>
    <button type="button" aria-haspopup="dialog" disabled={disabled}
      className="flex items-center gap-1.5 rounded-md px-2 py-1 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50" onClick={open}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round">
        <path d="M2 5h2m4 0h6M2 11h6m4 0h2"/><circle cx="6" cy="5" r="2"/><circle cx="10" cy="11" r="2"/>
      </svg>模型设置
    </button>
    <dialog ref={dialog} aria-labelledby="model-title" onClose={() => { request.current?.abort(); setApiKey(''); }}
      onCancel={event => { if (saving) event.preventDefault(); }}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl bg-white text-left text-slate-900 shadow-xl backdrop:bg-slate-950/30">
      <form className="grid grid-cols-1 gap-5 p-4 sm:p-6" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div>
          <h2 id="model-title" className="font-semibold">新会话模型设置</h2>
          <div className="mt-1 text-xs leading-5 text-slate-500">
            仅用于本浏览器当前用户的新会话。已有会话继续执行时，仍使用创建时的模型、网关和密钥。
          </div>
        </div>
        {settings ? <>
          <label className="text-sm font-medium">模型名称 <span className="ml-1 font-mono text-xs text-slate-500">LLM_MODEL</span>
            <input required maxLength={180} aria-label="LLM_MODEL" className={field} spellCheck={false} autoCapitalize="off"
              pattern={'[a-zA-Z0-9][a-zA-Z0-9_.:@+\\/\\-]*'} title="请填写模型 ID，例如 gpt-6.2-sol"
              value={draft.model} disabled={saving} onChange={e => setDraft({...draft, model:e.target.value})}/>
          </label>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="model-gateway" className="text-sm font-medium">网关地址 <span className="ml-1 font-mono text-xs text-slate-500">LLM_BASE_URL</span></label>
              <button type="button" className="text-xs text-blue-700 hover:underline" disabled={saving}
                onClick={() => {changeGateway(manual ? settings.default.base_url : ''); setManual(!manual);}}>
                {manual ? '从列表选择' : '手动填写'}
              </button>
            </div>
            {manual ? <>
              <input id="model-gateway" type="url" required aria-label="LLM_BASE_URL" className={field}
                placeholder="https://api.example.com/v1" autoComplete="off" spellCheck={false}
                autoCapitalize="off" maxLength={512} disabled={saving} value={draft.base_url}
                aria-invalid={invalid} aria-describedby="model-gateway-hint" onChange={e => changeGateway(e.target.value)} />
              <div id="model-gateway-hint" className={'mt-2 text-xs leading-5 ' + (invalid ? 'text-red-700' : 'text-slate-500')}>
                {invalid ? '请使用 HTTPS 地址，不含账号、查询参数或片段。本机可用 HTTP。' : '请填写可信网关的 API 根地址。后续请求和会话上下文将发往此地址。'}
              </div>
            </> : <>
              <select id="model-gateway" required aria-label="LLM_BASE_URL" title={draft.base_url}
                className={field} value={draft.base_url} disabled={saving}
                onChange={e => changeGateway(e.target.value)}>
                {!draft.base_url && <option value="" disabled>原网关未配置，请重新选择</option>}
                {settings.gateways.map(url => <option key={url} value={url}>{url}</option>)}
              </select>
              <div className="mt-2 break-all font-mono text-xs text-slate-500 sm:hidden">{draft.base_url}</div>
            </>}
          </div>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="model-api-key" className="text-sm font-medium">API 密钥 <span className="ml-1 font-mono text-xs text-slate-500">OPENAI_API_KEY</span></label>
              {hasDefaultKey && (draft.key_ref || apiKey) && <button type="button" className="text-xs text-blue-700 hover:underline"
                disabled={saving} onClick={() => {setDraft({...draft, key_ref:undefined}); setApiKey('');}}>用网关默认密钥</button>}
            </div>
            <input id="model-api-key" type="password" aria-label="OPENAI_API_KEY" className={field}
              autoComplete="new-password" spellCheck={false} autoCapitalize="off" maxLength={4096}
              required={needsKey} placeholder={draft.key_ref ? '已设置自定义密钥，留空保留' : needsKey ? '请输入该网关的专用密钥' : '留空使用网关默认密钥'}
              value={apiKey} onChange={e => setApiKey(e.target.value)} disabled={saving || !address || invalid} />
            <div className="mt-2 text-xs leading-5 text-slate-500">{needsKey ? '此网关需要专用密钥。' : ''}密钥在服务端加密保存，仅用于所选网关。</div>
          </div>
        </> : !error && <div role="status">正在读取配置…</div>}
        {error && <div role="alert" className="break-words text-sm text-red-700">{error}</div>}
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 text-sm">
          {settings && <button type="button" className="text-blue-700 hover:underline" disabled={saving}
            onClick={() => {setManual(false); setDraft(settings.default); setApiKey(''); setError('');}}>恢复服务端默认值</button>}
          <button className="ml-auto rounded-lg px-2 py-2 hover:bg-slate-100" type="button" disabled={saving}
            onClick={() => dialog.current?.close()}>取消</button>
          <button className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            type="submit" disabled={saving || !settings || !draft.model.trim() || !address || invalid || (needsKey && !apiKey.trim())}>
            {saving ? '应用中…' : '应用设置'}
          </button>
        </div>
      </form>
    </dialog>
  </>;
}
