import request from 'supertest';
import { OPERATOR, startApp, TestApp } from '../utils/app';

// Задачи 1.1 и 1.3: урезанная nova стартует, регистрации и входа через соцсети нет,
// локальный вход оператора платформы работает.
describe('урезанная nova', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  it.each([
    ['POST', '/api/v1/auth/email/register'],
    ['POST', '/api/v1/auth/email/register-demo'],
    ['POST', '/api/v1/auth/email/confirm'],
    ['POST', '/api/v1/auth/google/login'],
    ['POST', '/api/v1/auth/facebook/login'],
    ['POST', '/api/v1/auth/apple/login'],
    ['POST', '/api/v1/auth/twitter/login'],
  ])('%s %s отвечает «не найдено»', async (_m, path) => {
    const res = await request(t.url).post(path).send({});
    expect(res.status).toBe(404);
  });

  it.each([
    '/api/v1/products',
    '/api/v1/orders',
    '/api/v1/kanban',
    '/api/v1/files',
    '/api/v1/mcp-servers',
  ])('маршрут убранного модуля %s отсутствует', async (path) => {
    const res = await request(t.url).get(path);
    expect(res.status).toBe(404);
  });

  it('оператор платформы входит по паролю', async () => {
    const res = await request(t.url)
      .post('/api/v1/auth/email/login')
      .send({ email: OPERATOR.email(), password: OPERATOR.password() });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.password).toBeUndefined();
  });
});
