import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { commandGroups, getMenu, menuIds } from "./navigation";
import type { MenuId } from "./navigation";

type FormValue = string | boolean;
const PREVIEW_INVALIDATED = "입력이 바뀌었습니다. 사전 검사를 다시 실행하세요.";

interface Preview {
  project: string;
  command: string;
  values: Record<string, FormValue>;
}

const UPDATE_LABELS: Record<string, string> = {
  idle: "확인 전",
  checking: "업데이트 확인 중",
  downloading: "업데이트 다운로드 중",
  ready: "설치 준비 완료",
  installing: "설치 중",
  current: "최신 버전",
  error: "업데이트 오류",
  disabled: "자동 업데이트 비활성",
};

function getErrorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "요청을 완료하지 못했습니다.";
}

function platformLabel(platform: string): string {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform || "확인 중";
}

function validProjectId(value: string): boolean {
  return /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value) && !value.startsWith("demo-");
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function App() {
  const [info, setInfo] = useState<RentalDesktopInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [menuId, setMenuId] = useState<MenuId>("students");
  const [project, setProject] = useState("");
  const [selectedCommand, setSelectedCommand] = useState(getMenu("students").first);
  const [search, setSearch] = useState("");
  const [values, setValues] = useState<Record<string, FormValue>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [linkError, setLinkError] = useState("");
  const [output, setOutput] = useState("");
  const [lastResult, setLastResult] = useState<RentalRunResult | null>(null);
  const [challenge, setChallenge] = useState<RentalChallenge | null>(null);
  const [challengeText, setChallengeText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [updater, setUpdater] = useState<RentalUpdateState>({ status: "idle" });
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [accountEmail, setAccountEmail] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const showCommandOutput = useRef(false);
  const busyEventReceived = useRef(false);
  const commandBusy = busy && !loginBusy;

  const commands = useMemo(
    () => (info ? Object.values(info.catalog.commands) : []),
    [info],
  );
  const commandDefinition = info?.catalog.commands[selectedCommand];
  const formFingerprintMatches = Boolean(
    preview &&
      preview.project === project &&
      preview.command === selectedCommand &&
      preview.values === values,
  );

  const loadInfo = useCallback(async () => {
    const api = window.rental;
    if (!api) {
      setLoadError("앱 통신 모듈을 찾을 수 없습니다. 설치 파일을 다시 실행하거나 관리자에게 문의해 주세요.");
      return;
    }
    try {
      const nextInfo = await api.getInfo();
      setInfo(nextInfo);
      setProject((current) => current || nextInfo.project);
      setUpdater(nextInfo.updater);
      if (!busyEventReceived.current) setBusy(nextInfo.busy);
      setLoadError("");
    } catch (error) {
      setLoadError(getErrorText(error));
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  useEffect(() => {
    const api = window.rental;
    if (!api) return;
    return api.onEvent((event) => {
      if (event.type === "output") {
        if (showCommandOutput.current) setOutput((current) => `${current}${event.text}`.slice(-180_000));
        return;
      }
      if (event.type === "confirmation") {
        setChallenge({ challengeId: event.challengeId, phrase: event.phrase });
        setChallengeText("");
        setStatusText("확인 대기 중");
        return;
      }
      if (event.type === "busy") {
        busyEventReceived.current = true;
        setBusy(event.busy);
        return;
      }
      if (event.type === "update") {
        setUpdater((current) => ({ ...current, ...event, status: event.status ?? current.status }));
      }
    });
  }, []);

  const openMenu = (next: MenuId) => {
    if (commandBusy || next === menuId) return;
    setMenuId(next);
    setSearch("");
    chooseCommand(getMenu(next).first);
  };

  const chooseCommand = (key: string) => {
    if (commandBusy || key === selectedCommand) return;
    setSelectedCommand(key);
    setValues({});
    setLinkError("");
    setCopyMessage("");
    resetCommandState();
  };

  const updateValue = (key: string, value: FormValue) => {
    setValues((current) => ({ ...current, [key]: value }));
    resetCommandState(true);
  };

  const resetCommandState = (inputChanged = false) => {
    const needsNewPreview = inputChanged && (formFingerprintMatches || statusText === PREVIEW_INVALIDATED);
    showCommandOutput.current = false;
    setCopyMessage("");
    setPreview(null);
    setLastResult(null);
    setChallenge(null);
    setChallengeText("");
    setOutput("");
    setStatusText(needsNewPreview ? PREVIEW_INVALIDATED : "");
  };

  const execute = async (apply = false) => {
    const api = window.rental;
    if (!api || !commandDefinition) return;
    if (!validProjectId(project)) {
      setStatusText("Firebase 프로젝트 ID 형식을 확인해 주세요.");
      return;
    }
    if (busy) return;
    if (apply && !formFingerprintMatches) {
      setStatusText("입력값이 바뀌었습니다. 실제 적용 전에 사전 검사를 다시 실행해 주세요.");
      setPreview(null);
      return;
    }

    const requestValues = values;
    const request: RentalRunRequest = {
      project,
      command: selectedCommand,
      values: requestValues,
      apply,
    };
    showCommandOutput.current = true;
    setBusy(true);
    setLastResult(null);
    if (apply) {
      setPreview(null);
      setChallenge(null);
      setChallengeText("");
      setStatusText("적용 준비 중");
    } else {
      setOutput("");
      setChallenge(null);
      setChallengeText("");
      setStatusText(commandDefinition.write ? "사전 검사 중" : "조회 중");
    }

    try {
      const result = await api.run(request);
      setLastResult(result);
      if (result.cancelled) {
        setStatusText("취소됨");
      } else if (result.error) {
        setStatusText(`실행 실패: ${result.error}`);
      } else if (result.code !== 0) {
        setStatusText(`실행 실패 (종료 코드 ${result.code})`);
      } else if (commandDefinition.write && !apply) {
        setPreview({ project, command: selectedCommand, values: requestValues });
        setStatusText("사전 검사 완료");
      } else if (apply) {
        setStatusText("실행 완료");
      } else {
        setStatusText("조회 완료");
      }
    } catch (error) {
      setLastResult({ code: -1, message: getErrorText(error) });
      setStatusText(`실행 오류: ${getErrorText(error)}`);
    } finally {
      setChallenge(null);
      setChallengeText("");
      setBusy(false);
    }
  };

  const submitChallenge = async () => {
    if (!window.rental || !challenge || challengeText !== challenge.phrase || confirming) return;
    setConfirming(true);
    setStatusText("적용 중");
    try {
      const approved = await window.rental.confirm({ challengeId: challenge.challengeId, text: challengeText });
      if (!approved) throw new Error("확인이 거부되었습니다.");
      setChallenge(null);
      setChallengeText("");
    } catch (error) {
      setStatusText(`확인 요청을 전달하지 못했습니다: ${getErrorText(error)}`);
    } finally {
      setConfirming(false);
    }
  };

  const cancel = async () => {
    try {
      await window.rental?.cancel();
    } catch (error) {
      setStatusText(`취소 요청에 실패했습니다: ${getErrorText(error)}`);
    }
  };

  const login = async (reauth: boolean) => {
    if (!window.rental) return;
    showCommandOutput.current = false;
    setLoginBusy(true);
    setLoginError("");
    try {
      const result = await window.rental.login({ reauth });
      if (result.cancelled) return;
      if (result.error || result.code !== 0) {
        throw new Error(result.error || `로그인 명령이 종료 코드 ${result.code}로 끝났습니다.`);
      }
      setAccountEmail(result.accountEmail ?? "");
    } catch (error) {
      setLoginError(getErrorText(error));
    } finally {
      setLoginBusy(false);
    }
  };

  const openOfficial = async (key: string) => {
    setLinkError("");
    try {
      await window.rental?.openOfficial(key);
    } catch (error) {
      setLinkError(`페이지를 열지 못했습니다: ${getErrorText(error)}`);
    }
  };

  const updateAction = async () => {
    if (!window.rental) return;
    try {
      if (updater.status === "ready") {
        await window.rental.installUpdate();
      } else {
        await window.rental.checkForUpdates();
      }
    } catch (error) {
      setUpdater((current) => ({ ...current, status: "error", message: getErrorText(error) }));
    }
  };

  const copyText = async (text: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("클립보드를 사용할 수 없습니다.");
      await navigator.clipboard.writeText(text);
      setCopyMessage("복사했습니다.");
    } catch {
      setCopyMessage("복사하지 못했습니다.");
    }
    window.setTimeout(() => setCopyMessage(""), 3500);
  };

  if (loadError && !info) {
    return (
      <main className="startup-screen">
        <h1>앱을 시작할 수 없습니다</h1>
        <p className="startup-copy">{loadError}</p>
        <button className="button button-primary" type="button" onClick={() => void loadInfo()}>
          다시 시도
        </button>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="topbar">
          <h1>빌리러 오성</h1>
          <nav className="primary-nav" aria-label="주 메뉴">
            {menuIds.map((id) => (
              <button
                key={id}
                className="nav-link"
                type="button"
                aria-current={menuId === id ? "page" : undefined}
                disabled={commandBusy}
                onClick={() => openMenu(id)}
              >
                {getMenu(id).label}
              </button>
            ))}
          </nav>
          <div className="auth-actions">
            {accountEmail && <span className="account-caption" title={accountEmail}>{accountEmail}</span>}
            {loginBusy ? (
              <span className="account-caption" role="status">로그인 중…</span>
            ) : (
              <>
                {!accountEmail && <button className="login-button" type="button" onClick={() => void login(false)} disabled={busy}>Google 로그인</button>}
                <button className="login-button login-button-quiet" type="button" onClick={() => void login(true)} disabled={busy}>다시 인증</button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="content-area">
        {loadError && <div className="inline-alert alert-error" role="alert">{loadError}</div>}
        {loginError && <div className="inline-alert alert-error" role="alert">인증 오류: {loginError}</div>}
        {linkError && <div className="inline-alert alert-error" role="alert">{linkError}</div>}

        {info && <>
          <label className="project-control">
            <span>작업 프로젝트</span>
            <input
              aria-label="작업 Firebase 프로젝트 ID"
              autoComplete="off"
              disabled={commandBusy}
              maxLength={30}
              placeholder="Firebase 프로젝트 ID"
              aria-invalid={(project !== "" && !validProjectId(project)) || undefined}
              onChange={(event) => {
                setProject(event.target.value.trim());
                resetCommandState(true);
              }}
              spellCheck={false}
              value={project}
            />
          </label>
          <div className="commands-layout">
            <TaskPicker
              key={menuId}
              menuId={menuId}
              commands={commands}
              selected={selectedCommand}
              search={search}
              busy={commandBusy}
              onSearch={setSearch}
              onChoose={chooseCommand}
              onOpen={openOfficial}
              updateReady={updater.status === "ready"}
            />
            <div className="command-workspace">
              {commandDefinition && (
                <CommandPanel
                  key={selectedCommand}
                  command={commandDefinition}
                  fields={info.catalog.fields}
                  values={values}
                  project={project}
                  busy={busy}
                  canCancel={commandBusy}
                  confirming={confirming}
                  preview={formFingerprintMatches ? preview : null}
                  challenge={challenge}
                  challengeText={challengeText}
                  statusText={statusText}
                  output={output}
                  lastResult={lastResult}
                  onValueChange={updateValue}
                  onChooseFile={async (key) => {
                    const path = await window.rental?.chooseFile(key);
                    if (path) updateValue(key, path);
                  }}
                  onRun={() => void execute(false)}
                  onApply={() => void execute(true)}
                  onChallengeText={setChallengeText}
                  onConfirm={() => void submitChallenge()}
                  onCancel={() => void cancel()}
                  onClearOutput={() => setOutput("")}
                  onCopy={copyText}
                  copyMessage={copyMessage}
                />
              )}
              {selectedCommand === "updates" && (
                <UpdatePage
                  info={info}
                  updater={updater}
                  busy={busy}
                  onAction={() => void updateAction()}
                  onOpenReleases={() => void openOfficial("releases")}
                />
              )}
            </div>
          </div>
        </>}
      </main>
    </div>
  );
}

interface TaskPickerProps {
  menuId: MenuId;
  commands: RentalCommandDefinition[];
  selected: string;
  search: string;
  busy: boolean;
  onSearch: (query: string) => void;
  onChoose: (key: string) => void;
  onOpen: (key: string) => void;
  updateReady: boolean;
}

function TaskPicker({ menuId, commands, selected, search, busy, onSearch, onChoose, onOpen, updateReady }: TaskPickerProps) {
  const menu = getMenu(menuId);
  const groups = commandGroups(menuId, commands, search);
  const advanced = groups.flatMap((group) => group.commands.filter((command) => command.advanced));
  const option = (key: string, label: string) => (
    <button
      key={key}
      className="command-option"
      type="button"
      aria-pressed={selected === key}
      disabled={busy}
      onClick={() => onChoose(key)}
    >
      {label}
    </button>
  );
  const page = menu.page;

  return (
    <aside className="command-picker" aria-label={`${menu.label} 작업`}>
      {page && (page.key === "guide" ? (
        <button className="command-option" type="button" onClick={() => onOpen("manual")}>{page.label}</button>
      ) : option(page.key, page.key === "updates" && updateReady ? "앱 업데이트 설치 준비 완료" : page.label))}
      <label className="search-box">
        <input
          type="search"
          aria-label="작업 검색"
          placeholder={`${menu.label} 작업 검색`}
          value={search}
          disabled={busy}
          onChange={(event) => onSearch(event.target.value)}
        />
      </label>
      {groups.map((group) => {
        const visible = group.commands.filter((command) => !command.advanced);
        return visible.length > 0 && (
          <section className="command-group" key={group.id} aria-label={group.label}>
            <h2>{group.label}</h2>
            {visible.map((command) => option(command.key, command.label))}
          </section>
        );
      })}
      {advanced.length > 0 && (
        <details className="advanced-commands" open={search.trim() ? true : undefined}>
          <summary>고급 작업</summary>
          {advanced.map((command) => option(command.key, command.label))}
        </details>
      )}
      {groups.every((group) => group.commands.length === 0) && <p className="empty-note">검색 결과 없음</p>}
      {menu.links && (
        <div className="task-links" aria-label="외부 링크">
          {menu.links.map((link) => (
            <button className="text-button" key={link.key} type="button" onClick={() => onOpen(link.key)}>
              {link.label} <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

interface CommandPanelProps {
  command: RentalCommandDefinition;
  fields: Record<string, RentalFieldDefinition>;
  values: Record<string, FormValue>;
  project: string;
  busy: boolean;
  canCancel: boolean;
  confirming: boolean;
  preview: Preview | null;
  challenge: RentalChallenge | null;
  challengeText: string;
  statusText: string;
  output: string;
  lastResult: RentalRunResult | null;
  onValueChange: (key: string, value: FormValue) => void;
  onChooseFile: (key: string) => void | Promise<void>;
  onRun: () => void;
  onApply: () => void;
  onChallengeText: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onClearOutput: () => void;
  onCopy: (text: string) => Promise<void>;
  copyMessage: string;
}

function CommandPanel({
  command,
  fields,
  values,
  project,
  busy,
  canCancel,
  confirming,
  preview,
  challenge,
  challengeText,
  statusText,
  output,
  lastResult,
  onValueChange,
  onChooseFile,
  onRun,
  onApply,
  onChallengeText,
  onConfirm,
  onCancel,
  onClearOutput,
  onCopy,
  copyMessage,
}: CommandPanelProps) {
  const keys = [...(command.positional ? ["student"] : []), ...command.required, ...command.optional];
  const formRef = useRef<HTMLFormElement>(null);
  const challengeInput = useRef<HTMLInputElement>(null);
  const [formError, setFormError] = useState("");
  useEffect(() => {
    if (challenge) challengeInput.current?.focus();
  }, [challenge]);
  const requiredKeys = [...command.required, ...(command.positional ? ["student"] : [])];
  const webVariables = command.key === "web-config" && lastResult?.code === 0
    ? output.match(/^VITE_FIREBASE_(?:API_KEY|AUTH_DOMAIN|PROJECT_ID|APP_ID)=.+$/gm)
    : null;

  const validateForm = () => {
    if (!formRef.current?.reportValidity()) return false;
    const missingKey = requiredKeys.find((key) => {
      const value = values[key];
      return value === undefined || value === "" || value === false;
    });
    if (missingKey) {
      setFormError(`${fields[missingKey]?.label ?? missingKey}: 필수 항목입니다.`);
      document.getElementById(`field-${missingKey}`)?.focus();
      return false;
    }
    setFormError("");
    return true;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (validateForm()) onRun();
  };

  return (
    <article className="command-panel">
      <div className="command-panel-header">
        <h2>{command.label}</h2>
      </div>

      <form ref={formRef} className="command-form" onSubmit={handleSubmit}>
        {keys.length > 0 && (
          <div className="form-section field-grid">
            {keys.map((key, index) => {
              const field = fields[key];
              if (!field) return <p className="inline-alert alert-error" key={key}>지원하지 않는 입력 항목: {key}</p>;
              const required = command.required.includes(key) || (command.positional && key === "student");
              return (
                <FieldInput
                  key={key}
                  name={key}
                  field={field}
                  value={values[key] ?? (field.type === "boolean" ? false : "")}
                  required={required}
                  disabled={busy}
                  wide={keys.length === 1 || field.type === "file" || (keys.length > 2 && index === 0)}
                  onChange={(value) => { setFormError(""); onValueChange(key, value); }}
                  onChooseFile={async () => {
                    try {
                      setFormError("");
                      await onChooseFile(key);
                    } catch (error) {
                      setFormError(`파일을 선택할 수 없습니다. ${getErrorText(error)}`);
                    }
                  }}
                />
              );
            })}
          </div>
        )}

        {formError && <p className="form-error" role="alert">{formError}</p>}

        {command.key === "rules-rollback" && <p className="safety-note">현재 Firestore 보안 규칙을 이전 버전으로 교체합니다.</p>}
        {["delete-all", "purge-all", "purge", "delete"].includes(command.key) && (
          <p className="safety-note">삭제는 되돌릴 수 없습니다. 검사 결과에서 대상과 대여 기록을 확인하세요.</p>
        )}
        {values["initial-password"] && (command.key === "register" || command.key === "reset-all") && (
          <p className="safety-note">공통 초기 비밀번호는 타인 계정 접근 위험이 있습니다. 학생에게 개인별 비밀번호를 발급하고 첫 로그인 후 변경하도록 안내하세요.</p>
        )}

        {!challenge && <div className="action-row">
          {canCancel ? (
            <button className="button button-secondary" type="button" onClick={onCancel}>작업 취소 요청</button>
          ) : (
            <button className={`button ${preview ? "button-secondary" : "button-primary"}`} type="submit" disabled={busy}>
              {preview ? "다시 검사" : command.write ? "사전 검사 실행" : "조회 실행"}
            </button>
          )}
        </div>}
      </form>

      {challenge && (
        <section className="challenge-card" aria-labelledby="challenge-heading">
          <div className="challenge-heading-row"><h3 id="challenge-heading">최종 확인</h3></div>
          <p className="challenge-target">대상 프로젝트 <strong>{project}</strong></p>
          <div className="challenge-phrase"><code>{challenge.phrase}</code></div>
          <label className="field-label" htmlFor="challenge-input">위 문구 직접 입력</label>
          <input
            id="challenge-input"
            ref={challengeInput}
            autoComplete="off"
            disabled={confirming}
            onChange={(event) => onChallengeText(event.target.value)}
            spellCheck={false}
            value={challengeText}
          />
          <div className="action-row challenge-actions">
            <button className="button button-danger" type="button" disabled={confirming || challengeText !== challenge.phrase} onClick={onConfirm}>실제 적용 실행</button>
            {canCancel && <button className="button button-secondary" type="button" disabled={confirming} onClick={onCancel}>적용 취소</button>}
          </div>
        </section>
      )}

      {(statusText || output) && <section className="output-card" aria-label="실행 결과">
        <div className="output-heading">
          <h3 role="status">{statusText || "실행 결과"}</h3>
          <div className="output-actions">
            {webVariables?.length === 4 && <button className="quiet-button" type="button" onClick={() => void onCopy(webVariables.join("\n"))}>환경변수 복사</button>}
            {output && !busy && <button className="quiet-button" type="button" onClick={onClearOutput}>출력 지우기</button>}
          </div>
        </div>
        {webVariables?.length === 4 && copyMessage && <p className="copy-status" role="status">{copyMessage}</p>}
        {output && <pre className="output-body" aria-label="CLI 출력" tabIndex={0}>{output}</pre>}
        {preview && <div className="output-footer">
          <button className="button button-primary" type="button" disabled={busy} onClick={() => { if (validateForm()) onApply(); }}>
            적용 확인
          </button>
        </div>}
      </section>}
    </article>
  );
}

interface FieldInputProps {
  name: string;
  field: RentalFieldDefinition;
  value: FormValue;
  required: boolean;
  disabled: boolean;
  wide: boolean;
  onChange: (value: FormValue) => void;
  onChooseFile: () => void;
}

function FieldInput({ name, field, value, required, disabled, wide, onChange, onChooseFile }: FieldInputProps) {
  const id = `field-${name}`;
  const currentString = typeof value === "string" ? value : "";
  if (field.type === "boolean") {
    return (
      <div className={`field-wrap field-boolean ${wide ? "field-wide" : ""}`}>
        <label className="check-field" htmlFor={id}>
          <input id={id} type="checkbox" checked={value === true} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
          <span className="check-copy"><strong>{field.label}</strong></span>
        </label>
      </div>
    );
  }

  return (
    <div className={`field-wrap ${wide ? "field-wide" : ""}`}>
      <label className="field-label" htmlFor={id}>{field.label}{required && <span className="required-star" aria-label="필수"> *</span>}</label>
      {field.type === "select" ? (
        <select id={id} required={required} disabled={disabled} value={currentString} onChange={(event) => onChange(event.target.value)}>
          <option value="">선택</option>
          {(field.choices ?? []).map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      ) : field.type === "file" ? (
        <div className="file-input-control">
          <div className={`file-path ${currentString ? "has-file" : ""}`}>
            <span>{currentString ? fileName(currentString) : "선택된 파일 없음"}</span>
          </div>
          <button id={id} className="button button-secondary button-small" type="button" aria-label={`${field.label} 파일 선택`} disabled={disabled} onClick={onChooseFile}>파일 선택</button>
          {currentString && <button className="file-remove" type="button" disabled={disabled} onClick={() => onChange("")} aria-label={`${field.label} 선택 취소`}>×</button>}
        </div>
      ) : (
        <input
          id={id}
          autoComplete={field.type === "password" ? "new-password" : "off"}
          maxLength={4096}
          pattern={field.pattern}
          required={required}
          spellCheck={field.type === "text" && name !== "name" && name !== "query" ? false : undefined}
          type={field.type === "password" ? "password" : "text"}
          value={currentString}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {(name === "roster" || name === "file") && (
        <details className="field-help">
          <summary>JSON 예시</summary>
          <code>{name === "roster" ? '[{"studentId":"9900001","name":"가상 학생","grade":1}]' : '[{"category":"우산","name":"가상 우산","displayNo":1}]'}</code>
        </details>
      )}
    </div>
  );
}

interface UpdatePageProps {
  info: RentalDesktopInfo | null;
  updater: RentalUpdateState;
  busy: boolean;
  onAction: () => void;
  onOpenReleases: () => void;
}

function UpdatePage({ info, updater, busy, onAction, onOpenReleases }: UpdatePageProps) {
  const actionLabel = updater.status === "ready" ? "설치 후 앱 다시 시작" : updater.status === "checking" ? "확인 중" : updater.status === "downloading" ? "다운로드 중" : "업데이트 확인";
  const disabled = busy || updater.status === "checking" || updater.status === "downloading" || updater.status === "installing" || updater.status === "disabled";
  const progress = updater.status === "downloading" && typeof updater.progress === "number"
    ? Math.max(0, Math.min(100, updater.progress))
    : null;
  return (
    <div className="updates-page">
      <section className="update-status-card">
        <div className="update-status-main">
          <div><h2>{UPDATE_LABELS[updater.status] ?? updater.status}</h2>{updater.message && <p>{updater.message}</p>}</div>
        </div>
        {progress !== null && <div className="progress-wrap"><div className="progress-copy"><span>다운로드</span><strong>{Math.round(progress)}%</strong></div><progress max="100" value={progress}>{Math.round(progress)}%</progress></div>}
        <div className="update-meta-grid">
          <div><span>설치 버전</span><strong>{info?.version ?? "-"}</strong></div>
          {updater.version && <div><span>새 버전</span><strong>{updater.version}</strong></div>}
          <div><span>플랫폼</span><strong>{platformLabel(info?.platform ?? "")}</strong></div>
        </div>
        <div className="action-row update-actions">
          <button className="button button-primary" type="button" onClick={onAction} disabled={disabled}>{actionLabel}</button>
          <button className="button button-secondary" type="button" onClick={onOpenReleases}>공식 릴리스 보기 <span aria-hidden="true">↗</span></button>
        </div>
      </section>
    </div>
  );
}

export default App;
