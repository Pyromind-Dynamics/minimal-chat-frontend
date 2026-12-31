import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProductApiError, type RequestOptions } from '../api';
import { savedModel, type ConnectionResult, type ConversationModel, type ModelChoice, type ModelSettings, type ProductClient } from '../productClient';
import './ModelSettings.css';

const tokenPlan = 'https://token-plan-cn-east-1.pyromind-asia.cn/v1';
const tokenPlanModels = [
  'deepseek/deepseek-flash',
  'deepseek-v4-pro-0813',
  'qwen3.8-flash',
  'glm-5.3',
  'glm-5.4',
  'glm-5.3-flash',
  'glm-5.3-flashx',
];
const gateways = new Map([
  [tokenPlan, 'Token Plan'],
  ['https://sub2api.xsclymj.com/v1', 'Sub2API'],
  ['https://api.aivr.cc/v1', 'AIVR'],
  ['https://api.openai.com/v1', 'OpenAI'],
]);

function gatewayName(url: string) {
  return gateways.get(url) ?? url.replace(/^https?:\/\//i, '');
}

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
    if (error.status === 401) return '请先在「连接设置」中登录。';
    if (error.status === 422) return '请检查模型名称、网关地址和密钥。';
  }
  return '暂时无法获取或保存配置，请稍后重试。';
}

const icons = {
  layers: 'm12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2M12 14v3',
  down: 'm6 9 6 6 6-6', up: 'm6 15 6-6 6 6', back: 'm15 6-6 6 6 6', next: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6', check: 'M4 12.5 9.5 18 20 6', open: 'M6 18 18 6H7m11 0v11',
  sliders: 'M2 7h3m6 0h11M2 17h11m6 0h3M5 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
};

function Icon({name, size = 17}: {name: keyof typeof icons; size?: number}) {
  return <svg width={size} height={size} aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={icons[name]}/></svg>;
}

interface Props {
  client: ProductClient;
  options: RequestOptions;
  preferenceKey: string;
  conversationId: string | null;
  initiallyOpen: boolean;
  disabled: boolean;
  onNew: () => void;
}

function presets(settings: ModelSettings, selected: ModelChoice) {
  const choices = [selected, settings.default];
  for (const base_url of settings.gateways) {
    if (base_url !== tokenPlan && !choices.some(item => item.base_url === base_url)) {
      choices.push({base_url, model: settings.default.model});
    }
  }
  return choices.filter((choice, i) =>
    !(choice.base_url === tokenPlan && tokenPlanModels.includes(choice.model)) &&
    i === choices.findIndex(other => choice.model === other.model && choice.base_url === other.base_url));
}

export function ModelSettingsButton({client, options, preferenceKey, conversationId, initiallyOpen, disabled, onNew}: Props) {
  const noteId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const [settings, setSettings] = useState<ModelSettings>();
  const [locked, setLocked] = useState<ConversationModel>();
  const [selected, setSelected] = useState(() => conversationId ? undefined : savedModel(preferenceKey));
  const [edit, setEdit] = useState<ModelChoice>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    async function load() {
      try {
        if (conversationId) {
          const result = await client.conversationModel(conversationId, options, signal);
          if (!signal.aborted && result.model) setLocked(result);
        } else {
          const result = await client.modelSettings(options, signal);
          if (!signal.aborted && result.default) setSettings(result);
        }
      } catch (failure) {
        if (!signal.aborted) setError(problem(failure));
      }
    }
    void load();
    const sync = (event: StorageEvent) => {
      if (!conversationId && (!event.key || event.key === preferenceKey)) setSelected(savedModel(preferenceKey));
    };
    window.addEventListener('storage', sync);
    return () => { controller.abort(); window.removeEventListener('storage', sync); };
  }, [client, conversationId, options, preferenceKey, reload]);

  useLayoutEffect(() => {
    const dialog = panel.current;
    const anchor = trigger.current?.closest('.echo-composer-body');
    if (!open || !dialog || !anchor) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bottom = Math.max(10, window.innerHeight - rect.top + 10);
      const available = window.innerHeight - bottom - 12;
      dialog.style.left = Math.max(10, Math.min(rect.left, window.innerWidth - dialog.offsetWidth - 10)) + 'px';
      dialog.style.bottom = (available >= 240 ? bottom : 10) + 'px';
      dialog.style.maxHeight = (available >= 240 ? available : window.innerHeight - 24) + 'px';
    };
    dialog.showModal();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(dialog);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      dialog.close();
    };
  }, [open]);

  const current = selected ?? settings?.default;
  const display = conversationId ? locked : current;
  const label = display ? display.model : conversationId ? '会话模型' : '选择模型';
  const gateway = display?.base_url ? gatewayName(display.base_url) : '';
  function close() {
    setOpen(false);
    setEdit(undefined);
    setError('');
  }
  async function save(choice: ModelChoice, key?: string) {
    if (!settings || saving || conversationId) return;
    setSaving(true);
    setError('');
    try {
      const result = await client.prepareModel(choice, options, key);
      if (!panel.current?.open) return;
      const {model, base_url, key_ref} = result;
      const useDefault = !key_ref && model === settings.default.model && base_url === settings.default.base_url;
      if (useDefault) localStorage.removeItem(preferenceKey);
      else localStorage.setItem(preferenceKey, JSON.stringify({model, base_url, key_ref}));
      setSelected(useDefault ? undefined : result);
      close();
    } catch (failure) {
      setError(problem(failure));
    } finally { setSaving(false); }
  }

  function option(item: ModelChoice, grouped = false) {
    const {model, base_url} = item;
    const active = current?.model === model && current.base_url === base_url;
    const key_ref = current?.base_url === base_url ? current.key_ref : undefined;
    const needsKey = !key_ref && settings?.requires_api_key?.includes(base_url);
    return <button key={JSON.stringify([model, base_url])} type="button" className="model-option"
      aria-pressed={active} disabled={saving} title={model + ' · ' + base_url}
      onClick={() => {
        setError('');
        if (needsKey) setEdit(item);
        else if (active) close();
        else void save({model, base_url, key_ref});
      }}>
      <span><b>{model}</b>{!grouped && <small>{gatewayName(base_url)}</small>}</span>
      {!grouped && needsKey && <em>需填写密钥</em>}{active && <Icon name="check"/>}
    </button>;
  }

  return <>
    <div className="echo-model-slot">
      <button ref={trigger} type="button" className="echo-model" aria-describedby={noteId} aria-haspopup="dialog" aria-expanded={open}
        disabled={disabled && !conversationId} title={display ? [display.model, display.base_url].filter(Boolean).join(' · ') : label}
        aria-label={(conversationId ? '查看会话模型' : '选择新会话模型') + ' ' + label + ' ' + gateway}
        onClick={() => { setOpen(true); setError(''); setReload(value => value + 1); }}>
        <Icon name={conversationId ? 'lock' : 'layers'}/><b>{label}</b>
        {gateway && <span>{gateway}</span>}<Icon name={open ? 'up' : 'down'} size={14}/>
      </button>
      <small id={noteId} className="echo-model-note">模型筛选仅供测试，线上不提供</small>
    </div>
    {open && createPortal(<dialog ref={panel} aria-label={conversationId ? '当前会话模型' : '新会话模型'}
      className={`model-panel ${edit ? 'editing' : conversationId ? 'locked' : ''}`}
      onClick={event => { if (event.target === panel.current && !saving) close(); }}
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="model-content">
        {conversationId ? locked && <>
          <h2><Icon name="lock"/>当前会话的模型已固定</h2>
          <dl>
            <dt>模型</dt><dd>{locked.model}</dd>
            <dt>网关</dt><dd>{locked.base_url ?? '未记录可展示的地址'}</dd>
            <dt>API 密钥</dt><dd>{locked.api_key_configured ? '已配置' : '暂不可用'}</dd>
          </dl>
          <p>中断后继续执行，仍使用会话创建时的配置。</p>
        </> : settings && current && (edit
          ? <ModelForm client={client} options={options} choice={edit} settings={settings} saving={saving} save={save} close={close}
              back={() => { setEdit(undefined); setError(''); }}/>
          : <>
            <h3>新会话模型</h3>
            {presets(settings, current).map(item => option(item))}
            {settings.gateways.includes(tokenPlan) && <div role="group" aria-label="Token Plan" className="token-plan-options">
              <h3>Token Plan
                {settings.requires_api_key?.includes(tokenPlan) && !(current.base_url === tokenPlan && current.key_ref)
                  && <em>需填写密钥</em>}
              </h3>
              {tokenPlanModels.map(model => option({model, base_url: tokenPlan}, true))}
            </div>}
            <button type="button" className="model-configure" disabled={saving}
              onClick={() => {setEdit(current); setError('');}}>
              <Icon name="sliders" size={16}/>配置模型与网关<Icon name="next" size={15}/>
            </button>
          </>)}
        {!(conversationId ? locked : settings) && !error && <p role="status">正在读取模型配置…</p>}
        {error && <div role="alert">{error} {!edit && <button type="button"
          onClick={() => { setError(''); setReload(value => value + 1); }}>重试</button>}</div>}
        {conversationId && <button disabled={disabled} type="button" className="model-new"
          onClick={() => {close(); onNew();}}>新建会话并选择模型<Icon name="open" size={15}/></button>}
      </div>
    </dialog>, document.body)}
  </>;
}


function ModelForm({client, options, choice, settings, saving, save, close, back}: {
  client: ProductClient; options: RequestOptions;
  choice: ModelChoice; settings: ModelSettings; saving: boolean;
  save: (choice: ModelChoice, key?: string) => Promise<void>;
  close: () => void; back: () => void;
}) {
  const [draft, setDraft] = useState(choice);
  const [manual, setManual] = useState(!settings.gateways.includes(choice.base_url));
  const [key, setKey] = useState('');
  const [visible, setVisible] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionResult>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const address = draft.base_url.trim();
  const url = address.replace(/\/+$/, '');
  const preset = settings.gateways.includes(url) && !settings.requires_api_key?.includes(url);
  const needsKey = !draft.key_ref && !preset;
  const invalid = manual && !!address && !validGateway(address);
  const incomplete = invalid || !address || !draft.model.trim() || (needsKey && !key.trim());
  function resetTest() {
    request.current?.abort();
    request.current = null;
    setTesting(false);
    setResult(undefined);
  }

  async function testConnection() {
    if (request.current || saving || incomplete) return;
    const controller = new AbortController();
    request.current = controller;
    setResult(undefined);
    setTesting(true);
    try {
      const response = await client.testModelConnection(
        {...draft, model: draft.model.trim(), base_url: address}, options, key.trim(), controller.signal);
      if (!controller.signal.aborted) setResult(response);
    } catch (error) {
      if (!controller.signal.aborted) setResult({
        ok: false, message: error instanceof DOMException && error.name === 'TimeoutError' ? '连接超时' : problem(error),
        latency_ms: 0,
      });
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setTesting(false);
      }
    }
  }

  function changeGateway(base_url: string, model = draft.model) {
    resetTest();
    setDraft({model, base_url});
    setKey('');
    setVisible(false);
  }
  return <form onChange={resetTest} onSubmit={event => {
    event.preventDefault();
    event.stopPropagation();
    if (!saving && !testing && !incomplete) void save({...draft, model: draft.model.trim(), base_url: address}, key.trim());
  }}>
    <fieldset disabled={saving}>
      <h2><button type="button" aria-label="返回模型列表" onClick={back}><Icon name="back"/></button>
        配置新会话模型<button className="ml-auto" type="button" aria-label="关闭" onClick={close}><Icon name="close"/></button>
      </h2>
      <div className="model-label">
        <label htmlFor="model-id">模型名称</label>
        <button type="button" onClick={() => {changeGateway(settings.default.base_url); setDraft(settings.default); setManual(false);}}>
          恢复服务端默认值
        </button>
      </div>
      <div className="model-name-field">
        <input id="model-id" aria-label="LLM_MODEL" value={draft.model} required maxLength={180} spellCheck={false}
          pattern={'[a-zA-Z0-9][a-zA-Z0-9_.:@+\\/\\-]*'} title="请填写模型 ID，例如 gpt-6.2-sol" autoCapitalize="off"
          onChange={e => setDraft({...draft, model:e.target.value})}/>
        {url === tokenPlan && <PresetPicker id="token-plan-model" label="Token Plan 预设模型"
          items={tokenPlanModels} value={draft.model} compact
          onSelect={model => {resetTest(); setDraft({...draft, model});}}/>}
      </div>
      <div className="model-label">
        <label htmlFor="model-gateway">网关地址</label>
        <button type="button" onClick={() => {changeGateway(manual ? settings.default.base_url : ''); setManual(!manual);}}>
          {manual ? '从列表选择' : '手动填写'}
        </button>
      </div>
      {manual ? <>
        <input id="model-gateway" aria-label="LLM_BASE_URL" type="url" placeholder="https://api.example.com/v1"
          value={draft.base_url} aria-invalid={invalid} required maxLength={512} spellCheck={false}
          autoComplete="off" autoCapitalize="off" onChange={e => changeGateway(e.target.value)}/>
        <p className={invalid ? 'text-red-700' : ''}>{invalid ? '请填写 HTTPS 地址，去掉账号、查询参数和片段。本机回环地址可用 HTTP。'
          : '后续请求和会话上下文会发送至该网关，请使用可信地址。'}</p>
      </> : <PresetPicker id="model-gateway" label="LLM_BASE_URL" value={draft.base_url}
        items={settings.gateways} onSelect={base_url => {
          if (base_url === draft.base_url) return;
          changeGateway(base_url, base_url === tokenPlan && draft.model === settings.default.model
            ? tokenPlanModels[0] : draft.model);
        }}/>}
      <div className="model-label">
        <label htmlFor="model-key">API 密钥</label>
        {preset && (draft.key_ref || key) && <button type="button" onClick={() => changeGateway(draft.base_url)}>用网关默认密钥</button>}
      </div>
      <div className="model-key">
        <input type={visible ? 'text' : 'password'} id="model-key" aria-label="OPENAI_API_KEY" value={key}
          required={needsKey} disabled={invalid || !address} maxLength={4096} onChange={e => setKey(e.target.value)}
          autoComplete="new-password" autoCapitalize="off" spellCheck={false}
          placeholder={draft.key_ref ? '已设置自定义密钥，留空保留' : needsKey ? '请输入该网关的专用密钥' : '留空使用网关默认密钥'}/>
        <button type="button" disabled={!key} aria-label={visible ? '隐藏密钥' : '显示密钥'} aria-pressed={visible}
          onClick={() => setVisible(!visible)}><Icon name="eye"/></button>
      </div>
      <div className="model-test-note" role="status" aria-live="polite">
        {result ? <span className={result.ok ? 'model-success' : 'model-failure'}>
          {result.message}{result.latency_ms > 0 && ` · ${result.latency_ms} ms`}
        </span> : testing ? '正在请求模型…' : '测试会发送一次短请求，可能产生少量费用。'}
      </div>
      <div className="model-actions">
        <button type="button" className="model-test" disabled={testing || incomplete}
          onClick={event => { if (event.currentTarget.form?.reportValidity()) void testConnection(); }}>
          {testing ? '测试中…' : '测试连接'}
        </button>
        <button type="button" onClick={close}>取消</button>
        <button type="submit" disabled={testing || incomplete}>{saving ? '保存中…' : '保存并使用'}</button>
      </div>
    </fieldset>
  </form>;
}

function PresetPicker({id, label, items, value, onSelect, compact = false}: {
  id: string; label: string; items: string[]; value: string; onSelect: (value: string) => void; compact?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const expanded = active !== null;
  const selected = Math.max(items.indexOf(value), 0);
  const dismiss = () => setActive(null);
  function choose(item: string) {
    dismiss();
    onSelect(item);
  }
  useLayoutEffect(() => {
    if (active !== null) list.current?.children[active]?.scrollIntoView({block: 'nearest'});
  }, [active]);

  return <div className={compact ? 'preset-picker compact' : 'preset-picker'}>
    <button id={id} type="button" role="combobox" aria-label={label} title={value}
      aria-expanded={expanded} aria-controls={expanded ? id + '-list' : undefined} aria-haspopup="listbox"
      aria-activedescendant={expanded ? id + '-' + active : undefined}
      onBlur={dismiss} onClick={event => {
        event.currentTarget.focus({preventScroll:true});
        setActive(expanded ? null : selected);
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setActive(active === null ? selected : Math.max(0, Math.min(items.length - 1,
            active + (event.key === 'ArrowDown' ? 1 : -1))));
        } else if (expanded && ['Escape', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
          event.preventDefault();
          if (event.key === 'Escape') dismiss();
          else if (event.key === 'Home') setActive(0);
          else if (event.key === 'End') setActive(items.length - 1);
          else choose(items[active]);
        }
      }}>
      {!compact && <span>{value}</span>}<Icon name={expanded ? 'up' : 'down'} size={16}/>
    </button>
    {expanded && <div ref={list} id={id + '-list'} role="listbox" aria-label={label}
      onMouseDown={event => event.preventDefault()}>
      {items.map((item, index) => <div key={item} id={id + '-' + index} role="option"
        aria-selected={value === item} data-active={active === index} onClick={() => choose(item)}>
        <span>{!compact && gateways.has(item) && <b>{gatewayName(item)}</b>}{item}</span>
        {value === item && <Icon name="check" size={16}/>}
      </div>)}
    </div>}
  </div>;
}
