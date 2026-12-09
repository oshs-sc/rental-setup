const sectionLabels = {
  accounts: "학생 계정",
  schoolYear: "학년도 갱신",
  inventory: "재고",
  rentals: "대여",
  roles: "관리자 권한",
  diagnostics: "점검",
  firebase: "Firebase",
  security: "보안 규칙·인덱스",
};

type Section = keyof typeof sectionLabels;

const commandSections: Partial<Record<string, Section>> = {
  "학생 관리": "accounts",
  "학년도 갱신": "schoolYear",
  "물품 및 대여": "inventory",
  "관리자": "roles",
  "Firebase 초기 설정": "firebase",
  "점검 및 유지보수": "diagnostics",
};

const commandOverrides: Partial<Record<string, Section>> = {
  "rentals-summary": "rentals",
  "inventory-init": "inventory",
  "rules-status": "security",
  "rules-deploy": "security",
  "rules-rollback": "security",
  "indexes-status": "security",
  "indexes-deploy": "security",
};

interface Menu {
  label: string;
  first: string;
  sections: Section[];
  page?: { key: "guide" | "updates"; label: string };
  links?: { key: string; label: string }[];
}

export const menus = {
  students: { label: "학생", first: "list", sections: ["accounts", "schoolYear"] },
  items: { label: "물품", first: "products-list", sections: ["inventory", "rentals"] },
  operations: {
    label: "운영", first: "admins-list", sections: ["roles", "diagnostics"],
    page: { key: "guide", label: "관리자 매뉴얼" },
    links: [
      { key: "site", label: "대여 사이트" },
      { key: "admin", label: "웹 관리자 콘솔" },
      { key: "developer", label: "유지보수 문서" },
    ],
  },
  settings: {
    label: "설정", first: "updates", sections: ["firebase", "security"],
    page: { key: "updates", label: "앱 업데이트" },
    links: [{ key: "firebase", label: "Firebase 콘솔" }, { key: "pages", label: "웹 배포" }],
  },
} satisfies Record<string, Menu>;

export type MenuId = keyof typeof menus;
export const menuIds = Object.keys(menus) as MenuId[];

export function getMenu(id: MenuId): Menu {
  return menus[id];
}

export function commandGroups(menuId: MenuId, commands: RentalCommandDefinition[], search = "") {
  const query = search.trim().toLocaleLowerCase("ko");
  return getMenu(menuId).sections.map((section) => ({
    id: section,
    label: sectionLabels[section],
    commands: commands.filter((command) =>
      (commandOverrides[command.key] ?? commandSections[command.group] ?? "diagnostics") === section &&
      (!query || (command.advanced && "고급 작업".includes(query)) ||
        sectionLabels[section].toLocaleLowerCase("ko").includes(query) ||
        command.label.toLocaleLowerCase("ko").includes(query) || command.key.includes(query)),
    ),
  }));
}
