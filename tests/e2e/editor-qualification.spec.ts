import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { evidenceRoot } from './playwright.config';

const root = resolve(import.meta.dirname, '../..');
const fixtures = ['memo', 'duplicate-paragraphs', 'nested-numbering', 'merged-table', 'header-footer', 'human-review'];
const pageErrors = new WeakMap<Page,string[]>();
test.beforeEach(({page})=>{const errors:string[]=[];pageErrors.set(page,errors);page.on('pageerror',error=>errors.push(String(error)));});
test.afterEach(({page})=>{expect(pageErrors.get(page),'No uncaught browser errors, including cancellation rejections').toEqual([]);});
function oracle(path: string) {
  return JSON.parse(execFileSync('python3', [resolve(root, 'tests/e2e/docx-oracle.py'), path], { encoding: 'utf8' }));
}

test('memo: final unsaved keystroke is present in exported DOCX bytes', async ({ page }) => {
  await page.goto('/?mode=qualification');
  await page.getByLabel('Open DOCX', { exact: true }).setInputFiles(resolve(root, 'tests/fixtures/docx/memo.docx'));
  await expect(page.getByRole('status', { name: 'Document status' })).toContainText('Ready', { timeout: 30000 });
  const body = page.getByRole('textbox', { name: 'SuperDoc body (v2)', exact: true });
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('DOC PILOT FINAL UNSAVED 7319');
  await page.screenshot({ path: `${evidenceRoot}/memo-unsaved-marker.png`, fullPage: true });
  const after = await exportCurrent(page, `${evidenceRoot}/memo-edited.docx`);
  expect(after.paragraphs.join('\n')).toContain('DOC PILOT FINAL UNSAVED 7319');
});
async function exportCurrent(page: Page, path: string, fixture = 'memo') {
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export current DOCX' }).click();
  await (await downloaded).saveAs(path);
  const result = oracle(path);
  const validation = execFileSync(resolve(root, `apps/desktop/src-tauri/target/debug/docx-validate${process.platform === 'win32' ? '.exe' : ''}`), [path, resolve(root, `tests/fixtures/docx/${fixture}.docx`)], { encoding:'utf8' });
  await writeFile(path + '.rust-validation.json', validation);
  await writeFile(path + '.json', JSON.stringify(result, null, 2));
  return result;
}

for (const fixture of fixtures) {
  test(`${fixture}: forced no-edit export preserves protected document semantics`, async ({ page }) => {
    await mkdir(evidenceRoot, { recursive: true });
    const source = resolve(root, `tests/fixtures/docx/${fixture}.docx`);
    const before = oracle(source);
    const hash = createHash('sha256').update(await readFile(source)).digest('hex');
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('/?mode=qualification');
    await page.getByLabel('Open DOCX', { exact: true }).setInputFiles(source);
    await expect(page.getByRole('status', { name: 'Document status' })).toContainText('Ready', { timeout: 30000 });
    await expect(page.getByRole('button', { name: 'Export current DOCX' })).toBeEnabled();
    await page.screenshot({ path: `${evidenceRoot}/${fixture}-loaded.png`, fullPage: true });
    const after = await exportCurrent(page, `${evidenceRoot}/${fixture}-no-edit.docx`, fixture);
    await writeFile(`${evidenceRoot}/${fixture}-source.json`, JSON.stringify(before, null, 2));
    await writeFile(`${evidenceRoot}/${fixture}-browser-errors.json`, JSON.stringify(errors, null, 2));
    expect(createHash('sha256').update(await readFile(source)).digest('hex')).toBe(hash);
    expect.soft(after.missingRelationships).toEqual([]);
    expect.soft(after.resolvedRelationships).toEqual(expect.arrayContaining(before.resolvedRelationships));
    expect.soft(after.paragraphs).toEqual(before.paragraphs);
    expect.soft(after.insertions).toEqual(before.insertions);
    expect.soft(after.deletions).toEqual(before.deletions);
    expect.soft(after.comments).toEqual(before.comments);
    expect.soft(after.commentStarts.length).toBe(before.commentStarts.length);
    expect.soft(after.commentEnds.length).toBe(before.commentEnds.length);
    expect.soft(after.commentReferences.length).toBe(before.commentReferences.length);
    expect.soft(after.merges).toEqual(before.merges);
    expect.soft(after.sections).toBe(before.sections);
    expect.soft(Object.values(after.headersFooters).sort()).toEqual(Object.values(before.headersFooters).sort());
    const body = page.getByRole('textbox', { name: 'SuperDoc body (v2)', exact: true });
    await body.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' DOC PILOT FINAL UNSAVED 7319');
    await page.screenshot({ path: `${evidenceRoot}/${fixture}-edited.png`, fullPage: true });
    const edited = await exportCurrent(page, `${evidenceRoot}/${fixture}-edited.docx`, fixture);
    expect.soft(edited.paragraphs.join('\n')).toContain('DOC PILOT FINAL UNSAVED 7319');
    expect.soft(edited.insertions).toEqual(before.insertions);
    expect.soft(edited.deletions).toEqual(before.deletions);
    expect.soft(edited.comments).toEqual(before.comments);
    expect.soft(edited.commentStarts.length).toBe(before.commentStarts.length);
    expect.soft(edited.commentEnds.length).toBe(before.commentEnds.length);
    expect.soft(edited.commentReferences.length).toBe(before.commentReferences.length);
    expect.soft(edited.missingRelationships).toEqual([]);
  });
}

test('human-review: reject is mutation-free, accept changes only the targeted duplicate, undo restores it', async ({ page }) => {
  await page.goto('/?mode=qualification');
  const source = resolve(root, 'tests/fixtures/docx/human-review.docx');
  await page.getByLabel('Open DOCX', {exact:true}).setInputFiles(source);
  await expect(page.getByRole('status', {name:'Document status'})).toContainText('Ready', {timeout:30000});
  await page.getByRole('button', {name:'Preview targeted edit'}).click();
  await expect(page.getByRole('complementary', {name:'Structured edit preview'})).toBeVisible();
  await page.screenshot({path:`${evidenceRoot}/human-review-preview.png`,fullPage:true});
  await page.getByRole('button', {name:'Reject edit'}).click();
  const rejected = await exportCurrent(page, `${evidenceRoot}/human-review-rejected.docx`, 'human-review');
  expect(rejected.paragraphs).toEqual(oracle(source).paragraphs);
  await page.getByRole('button', {name:'Preview targeted edit'}).click();
  await page.getByRole('button', {name:'Accept edit'}).click();
  await expect(page.getByRole('complementary', {name:'Structured edit preview'})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.screenshot({path:`${evidenceRoot}/human-review-accepted.png`,fullPage:true});
  const accepted = await exportCurrent(page, `${evidenceRoot}/human-review-accepted.docx`, 'human-review');
  expect(accepted.paragraphs).toEqual(['obsolete valuereviewed value','Check the value','Review the released value']);
  const original = oracle(source);
  expect(accepted.insertions).toEqual(original.insertions);
  expect(accepted.deletions).toEqual(original.deletions);
  expect(accepted.comments).toEqual(original.comments);
  await page.getByRole('button', {name:'Undo DocPilot edit'}).click();
  const undone = await exportCurrent(page, `${evidenceRoot}/human-review-undo.docx`, 'human-review');
  expect(undone.paragraphs).toEqual(original.paragraphs);
});

test('autocomplete: Enter and click insert once, Escape dismisses without mutation, stale delayed response is ignored', async ({page}) => {
  await page.goto('/?mode=qualification');
  await page.getByLabel('Open DOCX', {exact:true}).setInputFiles(resolve(root,'tests/fixtures/docx/memo.docx'));
  await expect(page.getByRole('status', {name:'Document status'})).toContainText('Ready', {timeout:30000});
  await page.getByRole('textbox',{name:'SuperDoc body (v2)',exact:true}).click();
  await page.keyboard.press('Control+End');
  await page.getByRole('button',{name:'Suggest continuation'}).click();
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toBeVisible();
  await page.screenshot({path:`${evidenceRoot}/autocomplete-popup.png`,fullPage:true});
  await page.keyboard.press('Escape');
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toHaveCount(0);
  const dismissed = await exportCurrent(page,`${evidenceRoot}/memo-dismissed.docx`);
  expect(dismissed.paragraphs).toEqual(oracle(resolve(root,'tests/fixtures/docx/memo.docx')).paragraphs);
  await page.getByRole('textbox',{name:'SuperDoc body (v2)',exact:true}).click();
  await page.keyboard.press('Control+End');
  await page.getByRole('button',{name:'Suggest continuation'}).click();
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toHaveCount(0);
  let exported = await exportCurrent(page,`${evidenceRoot}/memo-autocomplete-enter.docx`);
  expect(exported.paragraphs.join('\n').split('Continue carefully.').length-1).toBe(1);
  await page.getByRole('textbox',{name:'SuperDoc body (v2)',exact:true}).click();
  await page.keyboard.press('Control+End');
  await page.getByRole('button',{name:'Suggest continuation'}).click();
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toBeVisible();
  await page.getByRole('button',{name:'Insert suggestion'}).dblclick();
  exported = await exportCurrent(page,`${evidenceRoot}/memo-autocomplete-click.docx`);
  expect(exported.paragraphs.join('\n').split('Continue carefully.').length-1).toBe(2);
  await page.getByLabel('Fixture response delay (ms)').fill('1000');
  await page.getByRole('textbox',{name:'SuperDoc body (v2)',exact:true}).click();
  await page.keyboard.press('Control+End');
  await page.getByRole('button',{name:'Suggest continuation'}).click();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(1200);
  await expect(page.getByRole('status',{name:'Continuation suggestion'})).toHaveCount(0);
  const stale = await exportCurrent(page,`${evidenceRoot}/memo-autocomplete-stale.docx`);
  expect(stale.paragraphs).toEqual(exported.paragraphs);
});

for (const operation of ['setParagraphStyle','setList','insertParagraphAfter','replaceWithTable']) {
  test(`${operation}: native operation exports real Word structures and preserves human review`, async ({page}) => {
    await page.goto('/?mode=qualification');
    await page.getByLabel('Open DOCX',{exact:true}).setInputFiles(resolve(root,'tests/fixtures/docx/human-review.docx'));
    await expect(page.getByRole('status',{name:'Document status'})).toContainText('Ready',{timeout:30000});
    await page.getByLabel('Qualification operation').selectOption(operation);
    await page.getByRole('button',{name:'Preview targeted edit'}).click();
    await expect(page.getByRole('complementary',{name:'Structured edit preview'})).toBeVisible();
    await page.getByRole('button',{name:'Accept edit'}).click();
    await expect(page.getByRole('complementary',{name:'Structured edit preview'})).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.screenshot({path:`${evidenceRoot}/${operation}-accepted.png`,fullPage:true});
    const path=`${evidenceRoot}/${operation}-accepted.docx`;
    const result=await exportCurrent(page,path,'human-review');
    const xml=execFileSync('python3',['-c','from zipfile import ZipFile; import sys; print(ZipFile(sys.argv[1]).read("word/document.xml").decode())',path],{encoding:'utf8'});
    if(operation==='setParagraphStyle')expect(xml).toMatch(/<w:pStyle[^>]*w:val="Heading1"/);
    if(operation==='setList')expect(result.numbering.length).toBe(1);
    if(operation==='insertParagraphAfter')expect(result.paragraphs.at(-1)).toBe('Record the release decision.');
    if(operation==='replaceWithTable') { expect(xml).toContain('<w:tbl>'); expect(result.paragraphs).toContain('Quality lead'); }
    expect(result.insertions).toEqual(oracle(resolve(root,'tests/fixtures/docx/human-review.docx')).insertions);
  });
}

test('tracked replacement preserves existing human changes and attributes the new suggestion',async({page})=>{
  await page.goto('/?mode=qualification');
  await page.getByLabel('Open DOCX',{exact:true}).setInputFiles(resolve(root,'tests/fixtures/docx/human-review.docx'));
  await expect(page.getByRole('status',{name:'Document status'})).toContainText('Ready',{timeout:30000});
  await page.getByLabel('Track AI changes').check();
  await page.getByRole('button',{name:'Preview targeted edit'}).click();
  await page.getByRole('button',{name:'Accept edit'}).click();
  await expect(page.getByRole('complementary',{name:'Structured edit preview'})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const result=await exportCurrent(page,`${evidenceRoot}/human-review-tracked.docx`,'human-review');
  expect(result.finalParagraphs.at(-1)).toBe('Review the released value');
  expect(result.insertions.some((r:{author:string})=>r.author==='DocPilot Reviewer')).toBe(true);
  expect(result.insertions.some((r:{author:string;text:string})=>r.author==='Human Reviewer'&&r.text==='reviewed value')).toBe(true);
});

test('stale preview refuses a typed change in the target paragraph',async({page})=>{
  await page.goto('/?mode=qualification');
  await page.getByLabel('Open DOCX',{exact:true}).setInputFiles(resolve(root,'tests/fixtures/docx/human-review.docx'));
  await expect(page.getByRole('status',{name:'Document status'})).toContainText('Ready',{timeout:30000});
  await page.getByRole('button',{name:'Preview targeted edit'}).click();
  await expect(page.getByRole('complementary',{name:'Structured edit preview'})).toBeVisible();
  await page.getByRole('textbox',{name:'SuperDoc body (v2)',exact:true}).click();
  await page.keyboard.press('Control+End'); await page.keyboard.type(' HUMAN FINAL');
  await page.getByRole('button',{name:'Accept edit'}).click();
  await expect(page.getByRole('alert')).toContainText('changed');
  const result=await exportCurrent(page,`${evidenceRoot}/human-review-stale.docx`,'human-review');
  expect(result.paragraphs.at(-1)).toBe('Check the value HUMAN FINAL');
});

test('human-review: an additive editor comment exports through native fidelity validation', async ({page}) => {
  await page.goto('/?mode=qualification');
  await page.getByLabel('Open DOCX', {exact: true}).setInputFiles(resolve(root, 'tests/fixtures/docx/human-review.docx'));
  await expect(page.getByRole('status', {name: 'Document status'})).toContainText('Ready', {timeout: 30000});
  await page.getByRole('button', {name: 'Add human comment fixture'}).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const exported = await exportCurrent(page, `${evidenceRoot}/human-review-additive-comment.docx`, 'human-review');
  expect(exported.comments).toEqual(expect.arrayContaining(oracle(resolve(root, 'tests/fixtures/docx/human-review.docx')).comments));
  expect(exported.comments).toHaveLength(2);
  expect(exported.comments.some((c: {text: string}) => c.text === 'Additional human review comment')).toBe(true);
  expect(exported.commentReferences).toHaveLength(2);
  await page.screenshot({path: `${evidenceRoot}/human-review-additive-comment.png`, fullPage: true});
});
