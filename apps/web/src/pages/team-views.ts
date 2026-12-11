// The Equipe page's views, apart from the page: the route checks `?view=` with them, and a route's search check stays
// in the app's first load while the page itself loads with the route (`autoCodeSplitting`).
export const TEAM_VIEWS = ["now", "list", "chart", "map", "sectors", "usage"] as const;
export type TeamView = (typeof TEAM_VIEWS)[number];
export const isTeamView = (v: unknown): v is TeamView => TEAM_VIEWS.includes(v as TeamView);
