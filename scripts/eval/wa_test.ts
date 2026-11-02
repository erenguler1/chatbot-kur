import { assertEquals } from 'jsr:@std/assert@1'
import { parseRows } from './wa.ts'

Deno.test('parseRows: plain array (normal terminal)', () => {
  assertEquals(parseRows('[\n  {\n    "n": 1\n  }\n]\n'), [{ n: 1 }])
  assertEquals(parseRows('[]\n'), [])
})

Deno.test('parseRows: agent wrapper', () => {
  assertEquals(parseRows('{"boundary":"x","rows":[{"n":0}],"warning":"…"}'), [{ n: 0 }])
  assertEquals(parseRows('{"boundary":"x","rows":[],"warning":"…"}'), [])
})

Deno.test('parseRows: anything else is null', () => {
  assertEquals(parseRows(''), null)
  assertEquals(parseRows('Initialising login role...'), null)
  assertEquals(parseRows('{"message":"error"}'), null)
})
