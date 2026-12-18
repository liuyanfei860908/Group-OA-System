import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

function extract(command, args) {
  return run(command, args, { maxBuffer: 1024 * 1024, timeout: 12000, killSignal: 'SIGKILL',
    env: { ...process.env, OMP_THREAD_LIMIT: '1' } }).then(result => result.stdout);
}

async function renderProofPages(file, directory, format) {
  await extract('pdftoppm', ['-f','1','-l','3','-scale-to','2200','-'+format,file,join(directory,'page')]);
  const pattern=format==='png' ? /^page-\d+\.png$/ : /^page-\d+\.jpg$/;
  return (await readdir(directory)).filter(name=>pattern.test(name)).sort().map(name=>join(directory,name));
}

export async function certificateImages(buffer, extension) {
  if (extension !== '.pdf') return [buffer];
  const directory=await mkdtemp(join(tmpdir(),'moumou-certificate-'));
  try {
    const file=join(directory,'certificate.pdf');
    await writeFile(file,buffer,{mode:0o600});
    const pages=await renderProofPages(file,directory,'jpeg');
    return await Promise.all(pages.map(page=>readFile(page)));
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
}

export async function readTenderProofText(buffer, extension, {acceptPdfText=text=>Boolean(text.trim()),acceptImageText=()=>true}={}) {
  const directory = await mkdtemp(join(tmpdir(), 'moumou-tender-'));
  const file = join(directory, 'material' + extension);
  const ocr = async image => {
    const args=[image,'stdout','-l','chi_sim+eng','--psm'];
    const text=await extract('tesseract',[...args,'6']);
    if (acceptImageText(text)) return text;
    const sparse=await extract('tesseract',[...args,'11']).catch(()=> '');
    return sparse.trim() ? text+'\n'+sparse : text;
  };
  try {
    await writeFile(file, buffer, { mode: 0o600 });
    if (extension !== '.pdf') return await ocr(file);
    const text = await extract('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-']);
    if (acceptPdfText(text)) return text;
    let images;
    try {
      images=await renderProofPages(file,directory,'png');
    } catch (error) {
      if (text.trim()) return text;
      throw error;
    }
    const pages = [text];
    for (const image of images) {
      pages.push(await ocr(image).catch(() => ''));
    }
    return pages.join('\n\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

