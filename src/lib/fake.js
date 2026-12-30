// Made-up but well-formed values, so that code under test accepts them. The
// Brazilian documents have correct check digits and belong to nobody known.
import { randomBytes, randomInt } from 'node:crypto';

const pick = (list) => list[randomInt(list.length)];
const digits = (n) => Array.from({ length: n }, () => randomInt(10));
const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gabriela', 'Heitor', 'Isabela', 'João', 'Larissa', 'Marcos'];
const LAST = ['Almeida', 'Barbosa', 'Cardoso', 'Dias', 'Ferreira', 'Gomes', 'Lima', 'Moreira', 'Nogueira', 'Oliveira', 'Ribeiro', 'Souza'];
const CITIES = [['São Paulo', 'SP'], ['Rio de Janeiro', 'RJ'], ['Belo Horizonte', 'MG'], ['Curitiba', 'PR'], ['Recife', 'PE'], ['Porto Alegre', 'RS']];
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function check(numbers, weights) {
  const rest = numbers.reduce((sum, n, i) => sum + n * weights[i], 0) % 11;
  return rest < 2 ? 0 : 11 - rest;
}
function cpf() {
  const base = digits(9);
  if (base.every((d) => d === base[0])) base[0] = (base[0] + 1) % 10;
  const first = check(base, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return [...base, first, check([...base, first], [11, 10, 9, 8, 7, 6, 5, 4, 3, 2])].join('');
}
function cnpj() {
  const base = [...digits(8), 0, 0, 0, 1];
  const first = check(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return [...base, first, check([...base, first], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])].join('');
}
const alphanumeric = (n) => { const set = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; return Array.from({ length: n }, () => set[randomInt(set.length)]).join(''); };
function endToEndId() {
  const stamp = new Date().toISOString().replace(/[-T:]/g, '').slice(0, 12);
  return `E${digits(8).join('')}${stamp}${alphanumeric(11)}`;
}

// CRC-16/CCITT-FALSE, the checksum that closes a BR Code.
export function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const field = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;
export function pixCode({ txid = alphanumeric(26), location = `pix.example.com/v2/${txid}`, name = 'LOJA EXEMPLO', city = 'SAO PAULO' } = {}) {
  const body = field('00', '01') + field('01', '12') + field('26', field('00', 'br.gov.bcb.pix') + field('25', location))
    + field('52', '0000') + field('53', '986') + field('58', 'BR') + field('59', name.slice(0, 25)) + field('60', city.slice(0, 15)) + field('62', field('05', '***')) + '6304';
  return body + crc16(body);
}

const GENERATORS = {
  firstName: () => pick(FIRST), lastName: () => pick(LAST), name: () => `${pick(FIRST)} ${pick(LAST)}`,
  email: () => `${plain(pick(FIRST))}.${plain(pick(LAST))}${randomInt(1000)}@example.com`,
  phone: () => `+55${pick(['11', '21', '31', '41', '81'])}9${digits(8).join('')}`,
  cpf, cnpj,
  cpfFormatted: () => cpf().replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'),
  cnpjFormatted: () => cnpj().replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5'),
  cep: () => digits(8).join(''), city: () => pick(CITIES)[0], state: () => pick(CITIES)[1], street: () => `Rua ${pick(LAST)}, ${randomInt(1, 2000)}`,
  company: () => `${pick(LAST)} ${pick(['Comércio', 'Serviços', 'Tecnologia'])} Ltda`,
  txid: () => alphanumeric(32), endToEndId, pixCode: () => pixCode(),
  hex: () => randomBytes(12).toString('hex'), url: () => `https://example.com/${alphanumeric(8)}`,
  amount: () => (randomInt(100, 100_000) / 100).toFixed(2), boolean: () => randomInt(2) === 1, word: () => pick(['azul', 'praia', 'vento', 'livro', 'campo', 'ponte']),
};
export const FAKE_NAMES = Object.keys(GENERATORS);
export function fake(name) { return Object.hasOwn(GENERATORS, name) ? GENERATORS[name]() : undefined; }
