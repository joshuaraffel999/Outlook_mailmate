import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  analyzeQuickPaste,
  buildContactsFromTable,
  extractContactFromDocumentText,
  extractContactsSmartFromText,
  extractTextFromLegacyDoc,
  mapSpreadsheetToContacts,
  parseCsvOrTsvText,
  parseExcelBuffer,
  parseQuickPasteContacts,
} from '../src/shared/parsers';

const USER_SAMPLE_TSV = `
==============================================================================
Adam Komosinski\tadam.komosinski07@gmail.com\tNew York, NY\t\tElectrical Engineering @ NYU Tandon. Into hardware, PC builds, PCBs and Python.
Israel Owolabi\tiowolabi@ur.rochester.edu\tRochester, NY\t\tPhD student in Electrical and Computer Engineering with focus on Medical imaging
Luke Weber\tweberdluke@gmail.com\tRochester NY\t\t4th Year Computer and Electrical Engineering Technology Student at Rochester Institute of Technology.
Christian Ebert\tcebert@albany.edu\tAlbany, NY, 12222\t\tI am a Electrical and Computer Engineering student at The University at Albany
Bernardo Sosa\tbsosag03@gmail.com\tBronx, NY\t\tHello! I am an Electrical and Electronics Engineer that loves learning about Mathematics and Physics.
Jelena Kovačević\tjelenak@nyu.edu\tNew York City\t\tDean Emerita and Paulette Goddard Professor of Electrical and Computer Engineering, NYU Tandon School of Engineering
Sidy Mbengue\tsidymbengu3@gmail.com\tNew York, NY\t\tA motivated Electrical and Computer Engineering student with a strong foundation in mathematics, logic, and programming.
Erica-Kouam\tericakouam37@gmail.com\tNew Rochelle, NY\t\tElectrical Engineering Technology Graduate (SUNY Canton). Focused on bare-metal firmware, concurrent C++ loops, and physical circuit validation
Andrew Reed\treedac1@sunypoly.edu\tUtica, NY\t\tCurrent undergrad at SUNY Polytechnic Institute majoring in Electrical/Computer Engineering and minoring in Computer Science. Prior Navy, 2004-2011
Christoph Champ\tchristoph.champ@gmail.com\tSeattle\t\tDevOps Architect, Cloud Solution Architect, Cloud Engineer, DevOps Engineer, Linux System Administrator, and Python programmer
Tarik Brown\ttarikcbrown2000@gmail.com\tBellevue, WA\t\tDevOps SWE at Blue Origin
Jason Helmick\tjasonhelmick@icloud.com\tRedmond, WA\t\tJason is a 30-year IT veteran and Microsoft PM for #PowerShell team. He is an avid supporter of the DevOps/PowerShell community.
Martin Renteria\trenteriamp96@gmail.com\tBellevue, WA\t\tFull-Stack & DevOps Engineer passionate about scalable cloud infrastructure, clean architecture, and web accessibility.
Ruslan Kolomiyets\tme@ruslan.one\tSpokane, WA\t\tCloud & DevOps Engineer | Full-stack
Don O'Neill\tsntxrr+github@gmail.com\tSeattle\t\tI'm a Windows/Linux SRE/DevOps kind of person. I am sntxrr on Twitter/IRC/slack/mastodon. he/him
Ely Erin Fox\tiamafoxinabox@gmail.com\tSeattle, WA\t\tInternet’s resident fox-unit, running hot on caffeine and bad ideas. DevOps and Security Engineer. Still drifting in geosynchronous orbit.
Henry Grantham\thgrantham@gmail.com\tSeattle, WA\t\tI am a Devops Engineer, Software Engineer, musician, artist and AI Expert.
Jonathan Wren\tjonathan@nowandwren.com\tSeattle, WA\t\tFull-stack and DevOps engineer passionate about crafting scalable, accessible web-based applications. Maintainer of @jrnl-org
Quin Hagerty\thagertyq@gmail.com\tSeattle Washington, United States\t\tHumana Associate working in DevOps. Currently trying to upskill as much as possible.
Chris Spalding\tcspalding93@gmail.com\tSeattle, WA\t\tBack-end web developer with some DevOps experience.
Elideus\taaron@elideus.net\tRedmond, WA\t\tGame developer and professional devops engineer
Richard Carrigan\tme@richardcarrigan.com\tKingston, WA\t\tMicrosoft Certified Trainer & Azure Administrator | Full-Stack Developer | DevOps Enthusiast | Technical Problem-Solver
Clint Shaw\tshaw.clint@gmail.com\tSeattle\t\tDevOps Engineer
David Pratte\tdavid@16b.dev\tSeattle, USA\t\tDevOps Enthusiast.
banzai\tdevops@banzai.io\tSeattle, WA\t\t
`.trim();

describe('multi-format parsers', () => {
  it('recognizes all 25 recipients from real-world 5-column TSV paste with empty column, locations, pipes, and Unicode names', () => {
    const analysis = analyzeQuickPaste(USER_SAMPLE_TSV);
    expect(analysis.format).toBe('tsv');
    expect(analysis.isTabular).toBe(true);
    expect(analysis.hasHeaderRow).toBe(false);
    expect(analysis.contacts).toHaveLength(25);

    const adam = analysis.contacts[0];
    expect(adam).toEqual({
      name: 'Adam Komosinski',
      email: 'adam.komosinski07@gmail.com',
      bioText: 'Electrical Engineering @ NYU Tandon. Into hardware, PC builds, PCBs and Python.',
      customFields: { location: 'New York, NY' },
    });

    const christian = analysis.contacts.find((c) => c.email === 'cebert@albany.edu');
    expect(christian?.customFields.location).toBe('Albany, NY, 12222');

    const jelena = analysis.contacts.find((c) => c.email === 'jelenak@nyu.edu');
    expect(jelena?.name).toBe('Jelena Kovačević');

    const ruslan = analysis.contacts.find((c) => c.email === 'me@ruslan.one');
    expect(ruslan?.bioText).toBe('Cloud & DevOps Engineer | Full-stack');

    const don = analysis.contacts.find((c) => c.email === 'sntxrr+github@gmail.com');
    expect(don?.name).toBe("Don O'Neill");

    const jonathan = analysis.contacts.find((c) => c.email === 'jonathan@nowandwren.com');
    expect(jonathan?.bioText).toContain('@jrnl-org');

    const richard = analysis.contacts.find((c) => c.email === 'me@richardcarrigan.com');
    expect(richard?.bioText).toContain('Microsoft Certified Trainer & Azure Administrator | Full-Stack Developer');

    const banzai = analysis.contacts.find((c) => c.email === 'devops@banzai.io');
    expect(banzai).toEqual({
      name: 'banzai',
      email: 'devops@banzai.io',
      bioText: '',
      customFields: { location: 'Seattle, WA' },
    });
  });

  it('handles the same 25-row sample when tabs are converted to multi-spaces', () => {
    const spaced = USER_SAMPLE_TSV.replace(/\t+/g, '    ');
    const analysis = analyzeQuickPaste(spaced);
    expect(analysis.format).toBe('multispace');
    expect(analysis.contacts).toHaveLength(25);
    expect(analysis.contacts[0].email).toBe('adam.komosinski07@gmail.com');
    expect(analysis.contacts[0].name).toBe('Adam Komosinski');
    expect(analysis.contacts[24].email).toBe('devops@banzai.io');
  });

  it('supports interactive column role overrides for tabular Quick Paste', () => {
    const analysis = analyzeQuickPaste(USER_SAMPLE_TSV);
    const overridden = analysis.columns.map((c) =>
      c.role === 'location' ? { ...c, role: 'ignore' as const } : c,
    );
    const rebuilt = buildContactsFromTable(analysis.tableRows, overridden);
    expect(rebuilt.contacts).toHaveLength(25);
    expect(rebuilt.contacts[0].customFields).toEqual({});
  });

  it('parses quoted CSV with inner commas and header row', () => {
    const csv = [
      'Name,Email,Location,Bio',
      '"Doe, Jane",jane@acme.com,"Albany, NY, 12222","Cloud, DevOps, and Python"',
      'John Smith,john@beta.io,"Seattle, WA","Backend Engineer"',
    ].join('\n');

    const analysis = analyzeQuickPaste(csv);
    expect(analysis.format).toBe('csv');
    expect(analysis.hasHeaderRow).toBe(true);
    expect(analysis.contacts).toHaveLength(2);
    expect(analysis.contacts[0]).toEqual({
      name: 'Doe, Jane',
      email: 'jane@acme.com',
      bioText: 'Cloud, DevOps, and Python',
      customFields: { location: 'Albany, NY, 12222' },
    });
  });

  it('parses Markdown tables cleanly', () => {
    const mdTable = [
      '| Name | Email | Bio |',
      '| --- | --- | --- |',
      '| Alice Smith | alice@example.com | Staff Security Engineer |',
      '| Bob Jones | bob@example.org | ML Researcher |',
    ].join('\n');

    const analysis = analyzeQuickPaste(mdTable);
    expect(analysis.format).toBe('markdown_table');
    expect(analysis.contacts).toHaveLength(2);
    expect(analysis.contacts[0]).toMatchObject({
      name: 'Alice Smith',
      email: 'alice@example.com',
      bioText: 'Staff Security Engineer',
    });
  });

  it('parses single-line Outlook/Gmail semicolon and comma recipient lists', () => {
    const list = 'Alice Smith <alice@a.com>; "Bob, Jr." <bob@b.com>, carol@c.com';
    const analysis = analyzeQuickPaste(list);
    expect(analysis.format).toBe('email_list');
    expect(analysis.contacts).toHaveLength(3);
    expect(analysis.contacts.map((c) => c.email)).toEqual([
      'alice@a.com',
      'bob@b.com',
      'carol@c.com',
    ]);
    expect(analysis.contacts[1].name).toBe('Bob, Jr.');
  });

  it('parses multi-line contact cards (both key-value and unlabeled blocks)', () => {
    const cards = [
      'Name: Adam Komosinski',
      'Email: mailto:adam.komosinski07@gmail.com',
      'Location: New York, NY',
      'Bio: Electrical Engineering @ NYU Tandon.',
      '',
      'Tarik Brown',
      'tarikcbrown2000@gmail.com',
      'Bellevue, WA',
      'DevOps SWE at Blue Origin',
    ].join('\n');

    const analysis = analyzeQuickPaste(cards);
    expect(analysis.format).toBe('cards');
    expect(analysis.contacts).toHaveLength(2);
    expect(analysis.contacts[0]).toMatchObject({
      name: 'Adam Komosinski',
      email: 'adam.komosinski07@gmail.com',
      bioText: 'Electrical Engineering @ NYU Tandon.',
      customFields: { location: 'New York, NY' },
    });
    expect(analysis.contacts[1]).toMatchObject({
      name: 'Tarik Brown',
      email: 'tarikcbrown2000@gmail.com',
      bioText: 'DevOps SWE at Blue Origin',
      customFields: { location: 'Bellevue, WA' },
    });
  });

  it('parses JSON array paste and quoted multi-line TSV cells', () => {
    const jsonText = JSON.stringify([
      { name: 'Jane Doe', email: 'jane@dev.io', company: 'Acme', bio: 'Staff Engineer' },
    ]);
    const jsonRes = analyzeQuickPaste(jsonText);
    expect(jsonRes.format).toBe('json');
    expect(jsonRes.contacts[0]).toEqual({
      name: 'Jane Doe',
      email: 'jane@dev.io',
      bioText: 'Staff Engineer',
      customFields: { company: 'Acme' },
    });

    const multiLineTsv =
      '\uFEFFAlice\t\u200Balice@corp.com\t"Line 1 of bio\nLine 2 of bio"\nBob\tbob@corp.com\t"Short bio"';
    const tsvRes = analyzeQuickPaste(multiLineTsv);
    expect(tsvRes.contacts).toHaveLength(2);
    expect(tsvRes.contacts[0].email).toBe('alice@corp.com');
    expect(tsvRes.contacts[0].bioText).toBe('Line 1 of bio\nLine 2 of bio');
  });

  it('parses mixed freeform lines', () => {
    const text = [
      'Alice Smith <alice@example.com>',
      'bob@company.io, Bob Jones, Staff ML Engineer',
      'carol@startup.co',
    ].join('\n');

    const contacts = parseQuickPasteContacts(text);
    expect(contacts).toHaveLength(3);
    expect(contacts[0]).toMatchObject({ email: 'alice@example.com', name: 'Alice Smith' });
    expect(contacts[1]).toMatchObject({ email: 'bob@company.io' });
    expect(contacts[2]).toMatchObject({ email: 'carol@startup.co' });
  });

  it('parses CSV files and maps columns with custom merge fields', () => {
    const csv = 'Email Address,Full Name,Bio,Company\nalice@acme.com,Alice Smith,10 yrs cloud,Acme';
    const sheet = parseCsvOrTsvText(csv, 'leads.csv');
    expect(sheet.suggestedMapping).toEqual({
      emailColumn: 'Email Address',
      nameColumn: 'Full Name',
      bioColumn: 'Bio',
    });
    const contacts = mapSpreadsheetToContacts(sheet, sheet.suggestedMapping);
    expect(contacts).toHaveLength(1);
    expect(contacts[0].customFields).toEqual({ Company: 'Acme' });
  });

  it('parses multi-sheet Excel (.xlsx) buffers accurately', () => {
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.json_to_sheet([{ Email: 'one@test.com', Name: 'User One' }]);
    const ws2 = XLSX.utils.json_to_sheet([
      { Email: 'two@test.com', Name: 'User Two', Resume: 'Rust systems engineer' },
    ]);
    XLSX.utils.book_append_sheet(wb, ws1, 'First');
    XLSX.utils.book_append_sheet(wb, ws2, 'Second');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = parseExcelBuffer(out, 'contacts.xlsx', 'Second');
    expect(parsed.sheetNames).toEqual(['First', 'Second']);
    expect(parsed.activeSheet).toBe('Second');
    const mapped = mapSpreadsheetToContacts(parsed, parsed.suggestedMapping);
    expect(mapped[0]).toMatchObject({
      email: 'two@test.com',
      name: 'User Two',
      bioText: 'Rust systems engineer',
    });
  });

  it('extracts email, name, and bio from a resume document', () => {
    const resume = [
      'Jordan Rivera',
      'Senior Distributed Systems Engineer',
      'Contact: jordan.rivera@techcorp.dev',
      '',
      'Experience: Built high-throughput messaging queues in Go and Rust.',
    ].join('\n');

    const contact = extractContactFromDocumentText(resume, 'Jordan_Rivera_Resume.pdf');
    expect(contact.email).toBe('jordan.rivera@techcorp.dev');
    expect(contact.name).toBe('Jordan Rivera');
    expect(contact.bioText).toContain('Distributed Systems');
  });

  it('auto-detects multi-contact .md list vs single resume', () => {
    const md = '- Alice <alice@a.com>\n- Bob <bob@b.com>\n- Carol <carol@c.com>';
    const contacts = extractContactsSmartFromText(md, 'list.md', 'auto');
    expect(contacts).toHaveLength(3);
  });

  it('extracts text from RTF-formatted legacy .doc files', () => {
    const rtf = '{\\rtf1\\ansi Hello World\\par Contact: sam@legacy.org}';
    const buf = new TextEncoder().encode(rtf).buffer;
    const doc = extractTextFromLegacyDoc(buf, 'sam.doc');
    expect(doc.text).toContain('sam@legacy.org');
    expect(doc.warning).toBeTruthy();
  });
});
