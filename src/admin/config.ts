// Where the admin editor reads and commits content. The site deploys from
// `branch` via .github/workflows/deploy.yml, so a commit here triggers a rebuild.
export const REPO = {
  owner: 'ericleonen',
  name: 'ericleonen.github.io',
  branch: 'master',
};

export const HOME_PATH = 'src/content/home.md';
