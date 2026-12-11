/** Whether a changed file (repo-relative, `/` separators) reaches players, so needs a deploy. */
export function needsDeploy(file: string, sky?: string | null): boolean;
