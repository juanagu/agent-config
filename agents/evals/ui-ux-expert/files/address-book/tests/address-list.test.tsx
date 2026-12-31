import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { AddressList } from '../src/address-list';

const initial = [
  { id: 'a1', label: 'Home', line: '12 Mill Lane, Bath' },
  { id: 'a2', label: 'Work', line: '4 Quay Street, Bristol' },
];

test('confirming removes the row and closes the dialog', async () => {
  render(<AddressList initial={initial} />);
  await userEvent.click(screen.getByRole('button', { name: 'Remove Home' }));
  await userEvent.click(screen.getByRole('button', { name: 'Remove address' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Home')).toBeNull();
});

test('Escape closes the dialog and keeps the row', async () => {
  render(<AddressList initial={initial} />);
  await userEvent.click(screen.getByRole('button', { name: 'Remove Work' }));
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('Work')).toBeTruthy();
});
