# 관리자 데스크톱 앱 배포

공개 설치본은 [GitHub Releases](https://github.com/oshs-sc/rental-setup/releases)에서 받습니다. Windows x64에서는 설치 EXE를 실행하고, Apple Silicon Mac에서는 DMG를 열어 앱을 응용 프로그램 폴더로 옮깁니다. 앱에는 Node.js와 관리 CLI가 포함되어 있어 사용자가 별도로 설치할 필요가 없습니다. Firebase Rules 배포와 실제 데이터 변경은 앱 업데이트와 별개의 작업입니다.

정식 배포는 Developer ID, Apple 공증, Authenticode 인증서나 업데이트 서명 키 없이 GitHub Actions에서 Windows x64와 macOS arm64 패키지를 빌드합니다. macOS 앱에는 앱 번들의 변경 여부를 확인하기 위한 ad-hoc 코드 봉인만 적용합니다. 이는 Apple이 확인한 개발자 신원이나 공증을 제공하지 않습니다. 앱은 공개 GitHub Release의 버전과 파일 이름을 확인하고, GitHub가 제공하는 각 설치 파일의 SHA-256 digest와 내려받은 파일의 해시가 일치하는지 검사합니다. 이 검사는 전송 중 파일 변경을 감지합니다. 저장소 또는 GitHub 계정의 릴리스 자체가 바뀐 경우를 별도 서명으로 증명하는 방식은 아닙니다. 앱에는 정식 공개 Release에만 `publicGitHubRelease: true` 신뢰 표식을 넣습니다. 개발 빌드에는 공개 업데이트가 활성화되지 않습니다.

새 버전은 앱 시작 때와 6시간 간격으로 확인하고, 화면에서 직접 확인할 수도 있습니다. 대여·계정 발급 등 CLI 작업 중에는 설치를 시작하지 않습니다. 업데이트가 준비되면 사용자가 작업을 마친 뒤 앱에서 설치와 재시작을 실행합니다. CLI의 사용자별 설정, Firebase 로그인, 발급 기록은 앱 설치 위치와 분리되어 있습니다.

## 정식 릴리스 만들기

1. `desktop/package.json`의 버전을 올리고 `desktop/package-lock.json`에도 같은 버전을 반영합니다. 버전은 안정 버전 `X.Y.Z` 형식이어야 합니다.
2. 변경을 검토하고 커밋한 뒤, 해당 커밋에 `vX.Y.Z` 태그를 만들어 GitHub에 올립니다. 태그의 버전은 `desktop/package.json`과 정확히 일치해야 합니다.
3. GitHub에서 **Actions → Desktop public release → Run workflow**를 열고 기본 브랜치 `main`과 생성한 `vX.Y.Z` 태그를 선택합니다.
4. 빌드가 성공하면 workflow가 Windows EXE, macOS DMG·ZIP, 블록맵을 초안 릴리스에 올립니다. 초안에 6개 파일이 모두 있고 GitHub API에서 SHA-256 digest를 제공하는지 확인한 뒤 공개합니다.

릴리스 빌드는 `npm ci`, CLI 테스트, 설정 동기화 검사, 데스크톱 테스트와 빌드, 각 운영체제 패키지 스모크 검사를 통과해야 합니다. 기존 태그에 릴리스가 있으면 덮어쓰지 않고 중단합니다. Firebase 운영 데이터는 수정하지 않습니다. GitHub Actions 인증서는 필요하지 않으며, 게시 단계에만 저장소 콘텐츠 쓰기 권한을 사용합니다.

## 설치 시 운영체제 안내

Developer ID로 식별되거나 Apple 공증된 앱이 아니므로 macOS에서 처음 실행할 때 개발자를 확인할 수 없다는 경고가 표시될 수 있습니다. 앱을 열어 경고가 발생하면 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**에서 설치를 허용하고, 다시 표시되는 확인 창에서 열기를 선택합니다. 앱이나 설치기가 Gatekeeper를 끄거나 격리 표시를 지우지 않습니다. 조직이 관리하는 Mac에서는 관리 정책에 따라 허용되지 않을 수 있습니다. [Apple의 안전한 앱 열기 안내](https://support.apple.com/ko-kr/102445)

Windows에서는 게시자 인증서가 없다는 SmartScreen 안내가 표시될 수 있습니다. 설치 파일은 위 GitHub Release의 해시 확인을 통과한 파일만 사용합니다.

## 개발 빌드와 검증 범위

빌드와 테스트에는 저장소의 `.node-version`에 고정된 Node 24.22.3을 사용합니다. 설치된 앱의 관리 CLI와 Mac 업데이트 도우미는 Electron에 내장된 Node로 실행됩니다.

```sh
npm ci
npm test
npm run config:check
cd desktop
npm ci
npm test
npm run build
```

Apple Silicon Mac에서는 `npm run dist:mac`, Windows x64에서는 `npm run dist:win`을 `desktop/`에서 실행합니다. 산출물은 `desktop/release/`에 생성됩니다. 개발 빌드는 자동 업데이트가 꺼져 있습니다. `npm run smoke:packaged -- darwin-arm64` 또는 `npm run smoke:packaged -- win-x64`로 패키지 실행을 검사합니다.

GitHub Actions는 각 플랫폼의 빌드 및 패키지 검사를 자동으로 실행하지만, 앱의 첫 실행, Google 로그인, 별도 Firebase 프로젝트에서의 실제 업무 흐름, 두 공개 버전 사이의 자동 업데이트 설치는 해당 운영체제에서 별도로 확인해야 합니다. 릴리스가 성공적으로 게시되었다는 사실만으로 이 실기기 확인까지 완료된 것은 아닙니다.
