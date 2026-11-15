/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  Box,
  Button,
  Checkbox,
  Container,
  ContentLayout,
  FormField,
  Header,
  Input,
  Modal,
  SpaceBetween,
  Table,
  Textarea,
} from '@cloudscape-design/components';
import React, { useEffect, useState } from 'react';

interface Todo {
  id: string;
  title: string;
  description?: string;
  completed: number;
  createdAt: string;
  updatedAt: string;
}

interface TodosPageProps {
  meta?: any; // Pilet metadata
}

export const TodosPage: React.FC<TodosPageProps> = ({ meta }) => {
  console.log('TodosPage rendering');
  const [todos, setTodos] = useState<Todo[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingTodo, setEditingTodo] = useState<Todo | null>(null);
  const [title, setTitle] = useState('');
  const apiBaseUrl = meta.config.apiUrl;
  const [description, setDescription] = useState('');

  useEffect(() => {
    fetchTodos();
  }, []);

  const fetchTodos = async () => {
    try {
      const response = await fetch(`${apiBaseUrl}/api/todos`);
      const data = await response.json();
      setTodos(data);
    } catch (error) {
      console.error('Failed to fetch todos:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = () => {
    setEditingTodo(null);
    setTitle('');
    setDescription('');
    setShowModal(true);
  };

  const handleEdit = (todo: Todo) => {
    setEditingTodo(todo);
    setTitle(todo.title);
    setDescription(todo.description || '');
    setShowModal(true);
  };

  const handleSave = async () => {
    console.log(`saving todos ${{ title, description }}`);
    try {
      if (editingTodo) {
        await fetch(`${apiBaseUrl}/api/todos/${editingTodo.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, description }),
        });
      } else {
        await fetch(`${apiBaseUrl}/api/todos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title, description }),
        });
      }
      setShowModal(false);
      fetchTodos();
    } catch (error) {
      console.error('Failed to save todo:', error);
    }
  };

  const handleToggle = async (todo: Todo) => {
    try {
      await fetch(`${apiBaseUrl}/api/todos/${todo.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: todo.completed ? 0 : 1 }),
      });
      fetchTodos();
    } catch (error) {
      console.error('Failed to toggle todo:', error);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await fetch(`${apiBaseUrl}/api/todos/${id}`, { method: 'DELETE' });
      fetchTodos();
    } catch (error) {
      console.error('Failed to delete todo:', error);
    }
  };

  return (
    <>
      <ContentLayout
        header={
          <Header
            variant="h1"
            description="Manage your tasks"
            actions={
              <Button variant="primary" onClick={handleCreate}>
                Create TODO
              </Button>
            }
          >
            TODO List
          </Header>
        }
      >
        <Container>
          <Table
            loading={loading}
            columnDefinitions={[
              {
                id: 'completed',
                header: 'Done',
                cell: (item) => (
                  <Checkbox
                    checked={item.completed === 1}
                    onChange={() => handleToggle(item)}
                  />
                ),
              },
              {
                id: 'title',
                header: 'Title',
                cell: (item) => (
                  <span
                    style={{
                      textDecoration: item.completed ? 'line-through' : 'none',
                    }}
                  >
                    {item.title}
                  </span>
                ),
              },
              {
                id: 'description',
                header: 'Description',
                cell: (item) => item.description || '-',
              },
              {
                id: 'actions',
                header: 'Actions',
                cell: (item) => (
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button onClick={() => handleEdit(item)}>Edit</Button>
                    <Button onClick={() => handleDelete(item.id)}>
                      Delete
                    </Button>
                  </SpaceBetween>
                ),
              },
            ]}
            items={todos}
            empty={
              <Box textAlign="center" color="inherit">
                <b>No todos</b>
                <Box padding={{ bottom: 's' }} variant="p" color="inherit">
                  Create your first todo to get started.
                </Box>
              </Box>
            }
          />
        </Container>
      </ContentLayout>

      <Modal
        visible={showModal}
        onDismiss={() => setShowModal(false)}
        header={editingTodo ? 'Edit TODO' : 'Create TODO'}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setShowModal(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={handleSave}>
                Save
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="m">
          <FormField label="Title">
            <Input value={title} onChange={(e) => setTitle(e.detail.value)} />
          </FormField>
          <FormField label="Description">
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.detail.value)}
            />
          </FormField>
        </SpaceBetween>
      </Modal>
    </>
  );
};
