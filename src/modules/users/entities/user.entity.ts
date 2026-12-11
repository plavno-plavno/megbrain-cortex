import {
  Column,
  AfterLoad,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  BeforeInsert,
  BeforeUpdate,
  ManyToMany,
  JoinTable,
} from 'typeorm';
import { Exclude, Expose } from 'class-transformer';
import bcrypt from 'bcryptjs';

//entities
import { Status } from 'src/modules/statuses/entities/status.entity';
import { EntityHelper } from '@utils/entity-helper';
import { Organization } from 'src/modules/organizations/entities/organization.entity';
import { AuthProvidersEnum } from 'src/modules/auth/auth-providers.enum';
import { RoleEntity } from '@modules/role/entities/role.entity';
import { Department } from '@departmentsModule/entities/department.entity';
@Entity()
export class User extends EntityHelper {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: String, unique: true })
  email: string;

  @Column({ nullable: true })
  @Exclude({ toPlainOnly: true })
  password: string;

  @Exclude({ toPlainOnly: true })
  public previousPassword: string;

  @AfterLoad()
  public loadPreviousPassword(): void {
    this.previousPassword = this.password;
  }

  @BeforeInsert()
  @BeforeUpdate()
  async setPassword() {
    if (this.previousPassword !== this.password && this.password) {
      const salt = await bcrypt.genSalt();
      this.password = await bcrypt.hash(this.password, salt);
    }
  }

  @Column({ default: AuthProvidersEnum.email })
  @Expose({ groups: ['me', 'admin'] })
  provider: string;

  @Index()
  @Column({ type: String, nullable: true })
  @Expose({ groups: ['me', 'admin'] })
  socialId: string | null;

  @Index()
  @Column({ type: String, nullable: true })
  firstName: string | null;

  @Index()
  @Column({ type: String, nullable: true })
  lastName: string | null;

  /** System language selected by the user (`LANGUAGES`); null means default. */
  @Column({ type: 'varchar', length: 5, nullable: true })
  language: string | null;

  @ManyToOne(() => Organization, {
    eager: true,
    onDelete: 'SET NULL',
  })
  organization: Organization;

  @ManyToOne(() => Department, {
    eager: true,
    onDelete: 'SET NULL',
  })
  department?: Department | null;

  @ManyToOne(() => Status, {
    eager: true,
    cascade: true,
  })
  status?: Status;

  @Column({
    type: 'date',
    nullable: true,
  })
  dateBirth?: Date | null;

  @Column({ type: String, nullable: true })
  @Index()
  @Exclude({ toPlainOnly: true })
  hash: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn()
  deletedAt: Date;

  /** User roles (design, decision 1b): permissions are the union of all role permissions. */
  @ManyToMany(() => RoleEntity, { eager: true })
  @JoinTable({
    name: 'user_role',
    joinColumn: { name: 'userId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'roleId', referencedColumnName: 'id' },
  })
  roles: RoleEntity[];

  @Column({
    nullable: true,
  })
  @Exclude({
    toPlainOnly: true,
  })
  twoFASecret?: string;

  @Exclude({
    toPlainOnly: true,
  })
  @CreateDateColumn({
    type: 'timestamp',
  })
  twoFAThrottleTime?: Date;

  @Column({
    default: false,
  })
  isTwoFAEnabled: boolean;

  title: string;

  @AfterLoad()
  loadTitle() {
    this.title = this.firstName + ' ' + this.lastName;
  }

  /** Immutable directory identifier (AD `objectGUID`); unique together with `directorySource`. */
  @Column({ type: String, nullable: true })
  directoryId: string | null;

  /** Directory the user originated from (`ad`); null if created in cortex or via OIDC. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  directorySource: 'ad' | null;

  /** Account DN for bind-based password verification. */
  @Column({ type: 'text', nullable: true })
  @Exclude({ toPlainOnly: true })
  directoryDn: string | null;

  /** Lowercase directory logins: `userPrincipalName`, `sAMAccountName`. */
  @Column({ type: 'text', array: true, default: '{}' })
  @Exclude({ toPlainOnly: true })
  directoryLogins: string[];

  /** Disabled by sync: sync only re-enables users disabled this way. */
  @Column({ type: 'boolean', default: false })
  disabledByDirectory: boolean;

  /**
   * Effective roles (direct and inherited from departments, org-structure "Effective roles"). Not a column: populated by
   * `UsersService.attachEffectiveRoles` wherever the request user is loaded.
   */
  @Exclude({ toPlainOnly: true })
  effectiveRoles?: RoleEntity[];

  /** User identifier at the client's OIDC provider (`sub`); used to look up the user on login. */
  @Index({ unique: true })
  @Column({ type: String, nullable: true })
  @Exclude({ toPlainOnly: true })
  ssoSubject: string | null;

  /** Phone number for WhatsApp notifications in E.164 format; can only be set by the user themselves. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  @Exclude({ toPlainOnly: true })
  phone: string | null;

  /** Preferred notification channel: `email` or `whatsapp`. */
  @Column({ type: 'varchar', length: 16, default: 'email' })
  @Exclude({ toPlainOnly: true })
  notificationChannel: 'email' | 'whatsapp';
}
