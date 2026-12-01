// Contracts signed and stored through the AYC Discord (/contract). Facts here come from the
// Operating Agreement of AYC IT Healthcare LLC (effective 2026-09-27) and the IRS EIN notice.
// The agreement text lives in config/contracts/*.md; this file fills in the parts that differ.
//
// Bump a template's version in `templates` whenever its .md text changes. Contracts already
// sent keep the exact text they were sent with (it is stored, hashed and signed).

export const company = {
  legalName: 'AYC IT Healthcare LLC',
  shortName: 'AYC IT Healthcare',
  tagline: 'A Scalable Technology Solution to modernize Pharmacy Operations',
  entity: 'a California limited liability company',
  address: '123 Example Street, Anytown, CA 90000',
  county: 'Example County',
  email: 'contact@aycit.org',
  operatingAgreementDate: 'September 27, 2026',
  // Operating Agreement §2.4: 8% reserved for employee equity, granted by the CEO.
  equityPoolPercent: 8.0,
};

// The managing members. Once a founder signs their founder agreement in Discord, the bot links
// their Discord account to this entry, and they can countersign for the Company.
// `grantsEquity`: only the CEO may grant from the employee pool (Operating Agreement §2.4).
export const officers = [
  {
    key: 'ceo',
    name: 'Avery Ellis',
    title: 'Chief Executive Officer',
    titles: 'Chief Executive Officer, Chief Data Officer and Chief Marketing Officer',
    interest: 37.5, // example value
    grantsEquity: true,
    sections: '3.2, 3.6 and 3.7',
    duties: [
      'overall Company leadership, strategic direction, executive management and organizational planning;',
      'business development, and representing the Company in ordinary business matters;',
      'coordination among Company officers and implementation of approved Company strategy;',
      'data science and analytics strategy, data quality and governance, and oversight of data products, as Chief Data Officer;',
      'marketing strategy, brand, customer acquisition and partnership development, shared with the other Chief Marketing Officers; and',
      'determining eligible employees and the amount of equity granted from the Future Employee Equity Pool.',
    ],
  },
  {
    key: 'coo',
    name: 'Riley Santos',
    title: 'Chief Operating Officer',
    titles: 'Chief Operating Officer and Chief Marketing Officer',
    interest: 37.5, // example value
    grantsEquity: false,
    sections: '3.5 and 3.6',
    duties: [
      'day-to-day business operations, operational processes and workflow development;',
      'personnel coordination, including oversight of the Human Resources and Research departments;',
      'service delivery, including prescription delivery operations and pharmacy partnerships;',
      'vendor and operational relationships, and execution of Company strategy; and',
      'marketing strategy, brand, customer acquisition and partnership development, shared with the other Chief Marketing Officers.',
    ],
  },
  {
    key: 'cfo',
    name: 'Morgan Hale',
    title: 'Chief Financial Officer',
    titles: 'Chief Financial Officer, Chief Technology Officer and Chief Marketing Officer',
    interest: 25.0, // example value
    grantsEquity: false,
    sections: '3.3, 3.4 and 3.6',
    duties: [
      'financial operations, budgeting, financial planning, reporting and controls, and assisting with tax and financial compliance;',
      'technology strategy, software development, technical infrastructure and technology architecture, as Chief Technology Officer;',
      'cybersecurity, technical security practices and data systems, including the Company\'s Discord workspace and its automation;',
      'oversight of the Software Engineering department; and',
      'marketing strategy, brand, customer acquisition and partnership development, shared with the other Chief Marketing Officers.',
    ],
  },
];

// Department keys match the Discord role keys in server.config.js. Leads report to `reportsTo`;
// staff and interns report to the department's Lead.
export const departments = {
  eng: { label: 'Software Engineering', lead: 'Software Engineering Lead', reportsTo: 'Chief Technology Officer (Morgan Hale)' },
  datasci: { label: 'Data Science & Analytics', lead: 'Data Science Lead', reportsTo: 'Chief Data Officer (Avery Ellis)' },
  research: { label: 'Healthcare Research', lead: 'Research Lead', reportsTo: 'Chief Operating Officer (Riley Santos)' },
  hr: { label: 'Human Resources', lead: 'Human Resources Lead', reportsTo: 'Chief Operating Officer (Riley Santos)' },
};

const LEAD_PEOPLE = [
  'Supervise, mentor and assign work to the department\'s staff and interns, and work with the Human Resources Lead on their recruiting, onboarding, check-ins, performance reviews and offboarding.',
  'Serve as, or assign, the mentor for each intern in the department and help carry out their learning plans.',
];
const DATA_RULE = 'Use only Company-approved systems and tools, and never place patient information, credentials or confidential Company data into personal accounts, unapproved AI tools or the Company Discord.';

// The 12 role contracts: 4 departments x Lead / Staff / Intern.
// kind 'team' uses team-member.md (equity compensation); kind 'intern' uses internship.md.
export const roles = [
  // ── Software Engineering ────────────────────────────────────────────────
  {
    key: 'eng-lead', kind: 'team', level: 'Lead', department: 'eng', title: 'Software Engineering Lead',
    duties: [
      'Lead the design, development, testing and release of the Company\'s software, including the Meridian platform, the Company website, and the customer, pharmacy and driver applications.',
      'Own the technical architecture and code quality of assigned systems: set coding standards, review pull requests and approve deployments, in line with the Chief Technology Officer\'s technology strategy.',
      'Plan and prioritize engineering work with the Chief Technology Officer, break projects into tasks and track them to completion.',
      'Lead pharmacy-system integration work and make sure integrations use only the minimum necessary data.',
      'Maintain security practices for code, credentials, repositories and infrastructure; lead the response to engineering incidents and report security incidents to Compliance.',
      ...LEAD_PEOPLE,
      'Keep technical documentation current.',
    ],
  },
  {
    key: 'eng-staff', kind: 'team', level: 'Staff', department: 'eng', title: 'Software Engineer',
    duties: [
      'Design, build, test and maintain features across the Company\'s web, mobile and backend systems, including Meridian, online ordering, payments, delivery tracking and APIs.',
      'Write clear, tested code; take part in code review; and follow the team\'s branching and deployment process.',
      'Investigate and fix bugs and production issues, and help with incident response when assigned.',
      'Work with Data Science, Research and Operations to turn requirements into working software.',
      'Help mentor interns on tasks assigned by the Software Engineering Lead.',
      'Never use real patient data in development or testing unless the Company has approved that environment.',
      DATA_RULE,
    ],
  },
  {
    key: 'eng-intern', kind: 'intern', level: 'Intern', department: 'eng', title: 'Software Engineering Intern',
    learning: [
      'Learn a professional software workflow: version control, code review, automated testing and deployment.',
      'Complete scoped learning projects under the mentor\'s supervision, using test or synthetic data only (for example, an order-status service or a Flutter mobile prototype).',
      'Shadow engineers in planning, design and debugging sessions to learn how production healthcare software is built.',
      'Learn secure-coding and privacy basics for healthcare technology, including why patient data stays out of development tools.',
      'Present a final project and receive written feedback from the mentor.',
    ],
  },

  // ── Data Science & Analytics ────────────────────────────────────────────
  {
    key: 'data-lead', kind: 'team', level: 'Lead', department: 'datasci', title: 'Data Science Lead',
    duties: [
      'Lead the Company\'s data science and analytics work, including delivery-operations analytics, medication-adherence analytics for Meridian, and business reporting, under the Chief Data Officer\'s strategy.',
      'Design data models, metrics and dashboards, and set standards for data quality, documentation and reproducibility.',
      'Apply the Company\'s data governance in practice: analysis environments hold only de-identified or minimum-necessary data, with access approved by the Chief Data Officer and Compliance.',
      'Coordinate with the Chief Technology Officer and Software Engineering on databases, data pipelines and infrastructure.',
      'Present findings and recommendations to the Leadership Group.',
      ...LEAD_PEOPLE,
    ],
  },
  {
    key: 'data-staff', kind: 'team', level: 'Staff', department: 'datasci', title: 'Data Scientist',
    duties: [
      'Collect, clean and analyze Company data to answer business and product questions, such as delivery times, zone performance, pharmacy volumes and adherence trends.',
      'Build and maintain dashboards, reports and analytical models with documented, reproducible code.',
      'Check data quality and flag problems to the Data Science Lead.',
      'Work with Software Engineering on data pipelines and with Research on study data.',
      'Use only approved, de-identified datasets unless the Chief Data Officer and Compliance approve otherwise in writing.',
      DATA_RULE,
    ],
  },
  {
    key: 'data-intern', kind: 'intern', level: 'Intern', department: 'datasci', title: 'Data Science Intern',
    learning: [
      'Learn how healthcare data is handled responsibly: de-identification, minimum-necessary access and approved tools.',
      'Complete supervised exercises in data cleaning, analysis and visualization using synthetic or de-identified data.',
      'Build a small analysis or dashboard project with regular feedback from the mentor.',
      'Learn how analytics questions are framed for operations and product decisions.',
      'Present findings at the end of the internship and receive written feedback.',
    ],
  },

  // ── Healthcare Research ─────────────────────────────────────────────────
  {
    key: 'research-lead', kind: 'team', level: 'Lead', department: 'research', title: 'Research Lead',
    duties: [
      'Lead the Company\'s healthcare and market research, including pharmacy operations and economics, prescription delivery, patient experience, medication adherence, and insurance, coupon and prior-authorization workflows.',
      'Design studies, surveys and interviews with pharmacies and patients; make sure participants give informed consent and that no protected health information is collected without Compliance approval.',
      'Review published literature, regulations and market data, and summarize findings for the Leadership Group and product teams.',
      'Maintain the research roadmap, plan projects and track deliverables.',
      'Work with Data Science on analysis and with Compliance on research ethics and privacy.',
      ...LEAD_PEOPLE,
    ],
  },
  {
    key: 'research-staff', kind: 'team', level: 'Staff', department: 'research', title: 'Research Associate',
    duties: [
      'Carry out assigned research projects, including literature and regulatory reviews, competitor and market analysis, and pharmacy and patient surveys.',
      'Draft survey instruments and interview guides, and collect and organize responses using approved tools.',
      'Write clear summaries, research briefs and presentations.',
      'Follow consent and privacy procedures, and never record protected health information outside approved systems.',
      'Help mentor interns on tasks assigned by the Research Lead.',
      DATA_RULE,
    ],
  },
  {
    key: 'research-intern', kind: 'intern', level: 'Intern', department: 'research', title: 'Healthcare Research Intern',
    learning: [
      'Learn applied research methods: literature review, survey design, interviewing and informed consent.',
      'Assist with supervised research projects, such as designing patient-experience or pharmacy-experience surveys, working only with anonymous or approved responses.',
      'Learn how pharmacy operations, insurance and prior-authorization workflows affect patients.',
      'Write a research brief with feedback from the mentor.',
      'Present findings at the end of the internship and receive written feedback.',
    ],
  },

  // ── Human Resources ─────────────────────────────────────────────────────
  {
    key: 'hr-lead', kind: 'team', level: 'Lead', department: 'hr', title: 'Human Resources Lead',
    duties: [
      'Run the Company\'s Human Resources department and serve as the day-to-day contact for people matters.',
      'Manage recruiting: job postings, applicant tracking, interview scheduling, interview scripts, and offer and acceptance communications, working with the Leadership Group and department Leads.',
      'Manage onboarding and offboarding, including approving onboarding requests in the Company Discord, issuing agreements through the Company\'s contract system, day-one checklists, and the return of Company property.',
      'Manage the staff and intern programs across all departments: placement, mentors, learning plans, check-ins, performance reviews, hour records and completion letters.',
      'Supervise, mentor and assign work to Human Resources staff and interns.',
      'Maintain personnel records securely and confidentially, outside the Company Discord.',
      'Draft, maintain and communicate the employee handbook and HR policies, including anti-harassment, time-off and conduct policies, and coordinate required trainings.',
      'Handle employee relations, including questions, concerns, complaints and workplace investigations, escalating to the Leadership Group where needed.',
      'Track employment-law compliance (worker classification, wage-and-hour rules, required notices and postings) with the Chief Financial Officer and outside advisors.',
    ],
  },
  {
    key: 'hr-staff', kind: 'team', level: 'Staff', department: 'hr', title: 'Human Resources Coordinator',
    duties: [
      'Support recruiting: post openings, screen applications, schedule interviews and send candidate communications using approved templates.',
      'Support onboarding and offboarding: prepare agreements in the Company\'s contract system, process onboarding requests and send checklists.',
      'Keep HR records and trackers accurate and confidential, outside the Company Discord.',
      'Answer routine employee and intern questions, and route other matters to the Human Resources Lead.',
      'Help coordinate trainings, events and time-off records.',
      DATA_RULE,
    ],
  },
  {
    key: 'hr-intern', kind: 'intern', level: 'Intern', department: 'hr', title: 'Human Resources Intern',
    learning: [
      'Learn how recruiting, onboarding and HR operations work at a healthcare-technology startup.',
      'Assist with supervised tasks such as drafting job descriptions, scheduling interviews and preparing onboarding materials, without access to confidential personnel files beyond what the mentor approves.',
      'Learn core California employment-law concepts that shape HR practice.',
      'Complete a project, such as an intern onboarding guide, with feedback from the mentor.',
      'Present the project at the end of the internship and receive written feedback.',
    ],
  },
];

// Every template the bot can send. `kind` picks the .md file and the signing rules.
export const templates = {
  founder: { file: 'founder.md', version: '2026-10-06', title: 'Founder Services, Intellectual Property and Confidentiality Agreement' },
  team: { file: 'team-member.md', version: '2026-10-06', title: 'Team Member Equity and Services Agreement' },
  intern: { file: 'internship.md', version: '2026-10-06', title: 'Unpaid Educational Internship Agreement' },
  equity: { file: 'equity-grant.md', version: '2026-10-06', title: 'Equity Grant Agreement (Profits Interest)' },
};

export const defaults = {
  teamHoursPerWeek: 20,
  internHoursPerWeek: 15,
  internWeeks: 12,
  vestingMonths: 48,
  cliffMonths: 12,
  location: 'remote, within California',
  // Company may repurchase vested equity within this many days after service ends.
  repurchaseDays: 180,
};

// Where signing threads open and where executed copies are filed.
export const channels = {
  signing: 'contract-signing',
  archive: 'contracts-archive',
  founders: 'founder-agreements', // founder agreements sign and file here instead
};
