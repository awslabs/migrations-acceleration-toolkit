---
title: Contributing
description: How to contribute to the MAT project and help improve AWS migration tools.
---

# Contributing to MAT

We welcome contributions from the community! Whether you're fixing bugs, adding features, improving documentation, or sharing examples, your contributions help make MAT better for everyone.

## Getting Started

### Prerequisites

Before contributing, make sure you have:

- **AWS Account**: For testing migration scenarios
- **Development Environment**: 
  - Node.js 16+ (for CLI development)
  - Python 3.8+ (for SDK development)
  - Docker (for containerization features)
  - Git

### Setting Up Development Environment

```bash
# Clone the repository
git clone https://github.com/aws/mat.git
cd mat

# Install dependencies
npm install

# Set up development environment
npm run setup:dev

# Run tests to verify setup
npm test
```

## Ways to Contribute

### 1. Bug Reports

Help us improve MAT by reporting bugs:

**Before Reporting:**
- Search existing issues to avoid duplicates
- Test with the latest version
- Gather relevant information (logs, configuration, environment)

**Bug Report Template:**
```markdown
## Bug Description
Brief description of the issue

## Steps to Reproduce
1. Step one
2. Step two
3. Step three

## Expected Behavior
What should happen

## Actual Behavior
What actually happens

## Environment
- MAT Version: 
- AWS Region: 
- Operating System: 
- Database Engine: 
- Error Logs: 

## Additional Context
Any other relevant information
```

### 2. Feature Requests

Suggest new features or improvements:

**Feature Request Template:**
```markdown
## Feature Description
Clear description of the proposed feature

## Use Case
Why is this feature needed? What problem does it solve?

## Proposed Solution
How should this feature work?

## Alternatives Considered
Other approaches you've considered

## Additional Context
Screenshots, mockups, or examples
```

### 3. Code Contributions

#### Development Workflow

1. **Fork the Repository**
   ```bash
   # Fork on GitHub, then clone your fork
   git clone https://github.com/YOUR_USERNAME/mat.git
   cd mat
   git remote add upstream https://github.com/aws/mat.git
   ```

2. **Create Feature Branch**
   ```bash
   git checkout -b feature/your-feature-name
   ```

3. **Make Changes**
   - Follow coding standards
   - Add tests for new functionality
   - Update documentation

4. **Test Your Changes**
   ```bash
   # Run unit tests
   npm test
   
   # Run integration tests
   npm run test:integration
   
   # Run linting
   npm run lint
   
   # Check code coverage
   npm run coverage
   ```

5. **Commit Changes**
   ```bash
   git add .
   git commit -m "feat: add new migration feature"
   ```

6. **Push and Create PR**
   ```bash
   git push origin feature/your-feature-name
   # Create pull request on GitHub
   ```

#### Coding Standards

**TypeScript/JavaScript:**
```typescript
// Use TypeScript for type safety
interface MigrationConfig {
  source: DatabaseConnection;
  target: DatabaseConnection;
  options?: MigrationOptions;
}

// Use async/await for asynchronous operations
async function executeMigration(config: MigrationConfig): Promise<MigrationResult> {
  try {
    const result = await migrationService.execute(config);
    return result;
  } catch (error) {
    logger.error('Migration failed', { error, config });
    throw error;
  }
}

// Use descriptive variable names
const migrationTaskId = await createMigrationTask(config);
const migrationProgress = await monitorMigrationProgress(migrationTaskId);
```

**Python:**
```python
# Follow PEP 8 style guide
from typing import Dict, List, Optional
import logging

class DatabaseMigration:
    """Handles database migration operations."""
    
    def __init__(self, config: Dict[str, Any]) -> None:
        self.config = config
        self.logger = logging.getLogger(__name__)
    
    async def execute_migration(
        self, 
        source_config: Dict[str, Any],
        target_config: Dict[str, Any]
    ) -> Dict[str, Any]:
        """Execute database migration with validation."""
        try:
            # Implementation here
            pass
        except Exception as e:
            self.logger.error(f"Migration failed: {e}")
            raise
```

#### Testing Guidelines

**Unit Tests:**
```typescript
// Use Jest for testing
describe('DatabaseAssessment', () => {
  let assessment: DatabaseAssessment;
  
  beforeEach(() => {
    assessment = new DatabaseAssessment(mockClient);
  });
  
  it('should assess Oracle database compatibility', async () => {
    const config = {
      engine: 'oracle',
      connection: mockOracleConnection
    };
    
    const result = await assessment.assess(config);
    
    expect(result.compatibilityScore).toBeGreaterThan(0);
    expect(result.recommendations).toBeDefined();
  });
});
```

**Integration Tests:**
```typescript
describe('End-to-End Migration', () => {
  it('should migrate MySQL to RDS successfully', async () => {
    // Set up test databases
    const sourceDb = await setupTestDatabase('mysql');
    const targetDb = await setupTestDatabase('rds-mysql');
    
    // Execute migration
    const migration = new DatabaseMigration(client);
    const result = await migration.execute({
      source: sourceDb.connection,
      target: targetDb.connection
    });
    
    // Validate results
    expect(result.status).toBe('completed');
    expect(result.dataAccuracy).toBeGreaterThan(0.99);
    
    // Cleanup
    await cleanupTestDatabase(sourceDb);
    await cleanupTestDatabase(targetDb);
  });
});
```

### 4. Documentation Contributions

Help improve MAT documentation:

**Types of Documentation:**
- API documentation
- User guides and tutorials
- Migration examples
- Best practices
- Troubleshooting guides

**Documentation Standards:**
- Use clear, concise language
- Include code examples
- Add screenshots where helpful
- Test all examples
- Follow existing structure

### 5. Example Contributions

Share real-world migration examples:

**Example Structure:**
```
examples/
├── oracle-to-aurora-postgresql/
│   ├── README.md
│   ├── assessment-config.json
│   ├── migration-config.json
│   ├── validation-scripts/
│   └── troubleshooting.md
├── mysql-to-rds/
└── vmware-to-ec2/
```

## Pull Request Process

### PR Requirements

1. **Clear Description**: Explain what changes you made and why
2. **Tests**: Include tests for new functionality
3. **Documentation**: Update relevant documentation
4. **Changelog**: Add entry to CHANGELOG.md
5. **Backwards Compatibility**: Ensure changes don't break existing functionality

### PR Template

```markdown
## Description
Brief description of changes

## Type of Change
- [ ] Bug fix
- [ ] New feature
- [ ] Breaking change
- [ ] Documentation update

## Testing
- [ ] Unit tests pass
- [ ] Integration tests pass
- [ ] Manual testing completed

## Checklist
- [ ] Code follows style guidelines
- [ ] Self-review completed
- [ ] Documentation updated
- [ ] Changelog updated
```

### Review Process

1. **Automated Checks**: CI/CD pipeline runs tests and checks
2. **Code Review**: Maintainers review code quality and design
3. **Testing**: Reviewers test functionality
4. **Approval**: At least one maintainer approval required
5. **Merge**: Maintainer merges after approval

## Community Guidelines

### Code of Conduct

We follow the [AWS Open Source Code of Conduct](https://aws.github.io/code-of-conduct.html):

- **Be respectful**: Treat everyone with respect and kindness
- **Be inclusive**: Welcome people of all backgrounds and identities
- **Be collaborative**: Work together constructively
- **Be professional**: Maintain professional standards

### Communication Channels

- **GitHub Issues**: Bug reports and feature requests
- **GitHub Discussions**: General questions and community discussions
- **Discord**: Real-time chat and community support
- **Email**: mat-team@amazon.com for private matters

## Development Setup

### Local Development

```bash
# Install development dependencies
npm install --include=dev

# Set up pre-commit hooks
npm run setup:hooks

# Start development server
npm run dev

# Run tests in watch mode
npm run test:watch
```

### Environment Configuration

```bash
# Copy example environment file
cp .env.example .env

# Configure AWS credentials
export AWS_PROFILE=development
export AWS_REGION=us-west-2

# Configure test databases
export TEST_MYSQL_URL=mysql://user:pass@localhost:3306/test
export TEST_POSTGRES_URL=postgresql://user:pass@localhost:5432/test
```

### Docker Development

```bash
# Build development image
docker build -t mat-dev -f Dockerfile.dev .

# Run development container
docker run -it --rm \
  -v $(pwd):/workspace \
  -e AWS_PROFILE=development \
  mat-dev bash

# Run tests in container
docker run --rm \
  -v $(pwd):/workspace \
  mat-dev npm test
```

## Release Process

### Versioning

MAT follows [Semantic Versioning](https://semver.org/):

- **MAJOR**: Breaking changes
- **MINOR**: New features (backwards compatible)
- **PATCH**: Bug fixes (backwards compatible)

### Release Checklist

1. **Update Version**: Bump version in package.json
2. **Update Changelog**: Document all changes
3. **Run Tests**: Ensure all tests pass
4. **Create Release**: Tag and create GitHub release
5. **Publish Packages**: Publish to npm/PyPI
6. **Update Documentation**: Deploy updated docs

## Recognition

### Contributors

All contributors are recognized in:
- CONTRIBUTORS.md file
- GitHub contributors page
- Release notes
- Annual contributor highlights

### Maintainer Path

Active contributors may be invited to become maintainers:

**Maintainer Responsibilities:**
- Review and merge pull requests
- Triage issues and discussions
- Guide project direction
- Mentor new contributors

**Becoming a Maintainer:**
- Consistent, high-quality contributions
- Deep understanding of MAT architecture
- Positive community interactions
- Commitment to project goals

## Getting Help

### For Contributors

- **Documentation**: Check existing docs first
- **GitHub Discussions**: Ask questions in discussions
- **Discord**: Join our Discord server for real-time help
- **Mentorship**: Request mentorship from maintainers

### For Users

- **User Guide**: Comprehensive user documentation
- **Examples**: Real-world migration examples
- **Support**: Community support through GitHub issues
- **Professional Support**: AWS Support for enterprise users

## Resources

### Useful Links

- [MAT GitHub Repository](https://github.com/aws/mat)
- [AWS Migration Hub](https://aws.amazon.com/migration-hub/)
- [AWS Database Migration Service](https://aws.amazon.com/dms/)
- [AWS Application Migration Service](https://aws.amazon.com/application-migration-service/)

### Learning Resources

- [AWS Migration Best Practices](https://aws.amazon.com/cloud-migration/)
- [Database Migration Patterns](https://aws.amazon.com/blogs/database/)
- [Application Modernization](https://aws.amazon.com/modern-apps/)

Thank you for contributing to MAT! Your efforts help make AWS migrations easier and more successful for everyone.