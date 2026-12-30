import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkAddress, checkNewPhotos, photoAddresses, type PhotoFiles } from './check-new-photos.ts';

const CDN = 'https://moths.pnwinsects.org';
const HEADER = 'species_slug,filename,photographer,cdn_folder';
const OLD = 'aaa-bbb,old.jpg,"Peterson, Merrill",';

function files(imageRows: string[], glossaryRows: string[] = []): PhotoFiles {
  return {
    images: [HEADER, ...imageRows, ''].join('\n'),
    glossary: ['term,definition,image_filename,photographer', ...glossaryRows, ''].join('\n'),
  };
}

const noWait = async (): Promise<void> => {};
const found = async (): Promise<number> => 200;

/** Answers each request with the next entry; an Error is thrown, as fetch would. */
function answers(...replies: Array<number | Error>): { request: () => Promise<number>; calls: () => number } {
  let calls = 0;
  return {
    request: async () => {
      const reply = replies[Math.min(calls++, replies.length - 1)]!;
      if (reply instanceof Error) throw reply;
      return reply;
    },
    calls: () => calls,
  };
}

async function checkedBetween(base: PhotoFiles, head: PhotoFiles): Promise<string[]> {
  return (await checkNewPhotos({ base, head, request: found })).checked;
}

describe('which addresses are new', () => {
  it('uses the species slug as the folder when cdn_folder is blank', async () => {
    const head = files([OLD, 'ccc-ddd,new.jpg,Someone,']);
    assert.deepEqual(await checkedBetween(files([OLD]), head), [`${CDN}/ccc-ddd/new.jpg`]);
  });

  it('uses cdn_folder when it is filled', async () => {
    const head = files([OLD, 'ccc-ddd,new.jpg,Someone,earlier-name']);
    assert.deepEqual(await checkedBetween(files([OLD]), head), [`${CDN}/earlier-name/new.jpg`]);
  });

  it('encodes spaces and other characters in a filename', () => {
    const addresses = photoAddresses(files(
      ['ccc-ddd,Ccc ddd-A-D.jpg,Someone,'],
      ['Vein,"A vein, forked",veins #2?.jpg,'],
    ));
    assert.deepEqual([...addresses], [
      `${CDN}/ccc-ddd/Ccc%20ddd-A-D.jpg`,
      `${CDN}/glossary/veins%20%232%3F.jpg`,
    ]);
  });

  it('checks a new glossary image, and skips a term that has none', async () => {
    const head = files([OLD], ['Abdomen,"Rear, segmented",body.jpg,', 'Wing,For flying,,']);
    assert.deepEqual(await checkedBetween(files([OLD]), head), [`${CDN}/glossary/body.jpg`]);
  });

  it('checks a row whose filename or folder changed', async () => {
    assert.deepEqual(
      await checkedBetween(files([OLD]), files(['aaa-bbb,renamed.jpg,Someone,'])),
      [`${CDN}/aaa-bbb/renamed.jpg`],
    );
    assert.deepEqual(
      await checkedBetween(files([OLD]), files(['aaa-bbb,old.jpg,Someone,elsewhere'])),
      [`${CDN}/elsewhere/old.jpg`],
    );
  });

  it('checks nothing when rows change without changing an address', async () => {
    // Another photographer, and a species rename that keeps the folder (ADR 0054).
    const head = files(['eee-fff,old.jpg,Another Person,aaa-bbb']);
    assert.deepEqual(await checkedBetween(files([OLD]), head), []);
  });

  it('checks nothing, and requests nothing, when no rows were added', async () => {
    const { request, calls } = answers(404);
    const result = await checkNewPhotos({ base: files([OLD]), head: files([OLD]), request });
    assert.deepEqual(result, { checked: [], failures: [] });
    assert.equal(calls(), 0);
  });

  it('throws when a column it reads is missing, rather than finding no rows', () => {
    const images = 'species_slug,file,cdn_folder\naaa-bbb,old.jpg,\n';
    assert.throws(() => photoAddresses({ ...files([]), images }), /no "filename" column/);
    const glossary = 'term,definition,image\nWing,For flying,wing.jpg\n';
    assert.throws(() => photoAddresses({ ...files([]), glossary }), /no "image_filename" column/);
  });
});

describe('requesting an address', () => {
  it('reports a missing photograph with its address, without trying again', async () => {
    const { request, calls } = answers(404);
    const head = files([OLD, 'ccc-ddd,missing.jpg,Someone,']);
    const { failures } = await checkNewPhotos({ base: files([OLD]), head, request, wait: noWait });
    assert.deepEqual(failures, [{ url: `${CDN}/ccc-ddd/missing.jpg`, reason: 'status 404' }]);
    assert.equal(calls(), 1);
  });

  it('requests every new address, more than it runs at once', async () => {
    const added = Array.from({ length: 20 }, (_, i) => `ccc-ddd,${i}.jpg,Someone,`);
    const { request, calls } = answers(404);
    const { failures } = await checkNewPhotos({ base: files([]), head: files(added), request, wait: noWait });
    assert.equal(calls(), 20);
    assert.equal(failures.length, 20);
  });

  for (const [name, reply] of [
    ['a server error', 503],
    ['a 429', 429],
    ['a timeout', new Error('timed out')],
  ] as const) {
    it(`passes when ${name} is followed by success`, async () => {
      const { request, calls } = answers(reply, 200);
      assert.equal(await checkAddress('u', request, noWait), null);
      assert.equal(calls(), 2);
    });

    it(`fails after three more tries when ${name} does not clear`, async () => {
      const { request, calls } = answers(reply);
      const reason = await checkAddress('u', request, noWait);
      assert.match(reason ?? '', /(status \d+|timed out), after 4 tries/);
      assert.equal(calls(), 4);
    });
  }
});
