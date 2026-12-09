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

  /** Язык системы, выбранный пользователем (`LANGUAGES`); null — по умолчанию. */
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

  /** Роли пользователя (design, решение 1б): права — объединение прав всех ролей. */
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

  /** Неизменный идентификатор в каталоге (`objectGUID` AD); уникален вместе с `directorySource`. */
  @Column({ type: String, nullable: true })
  directoryId: string | null;

  /** Каталог, из которого пришёл пользователь (`ad`); null — заведён в cortex или через OIDC. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  directorySource: 'ad' | null;

  /** DN учётной записи для проверки пароля bind'ом. */
  @Column({ type: 'text', nullable: true })
  @Exclude({ toPlainOnly: true })
  directoryDn: string | null;

  /** Логины каталога в нижнем регистре: `userPrincipalName`, `sAMAccountName`. */
  @Column({ type: 'text', array: true, default: '{}' })
  @Exclude({ toPlainOnly: true })
  directoryLogins: string[];

  /** Отключён синхронизацией: только такого пользователя синхронизация включает обратно. */
  @Column({ type: 'boolean', default: false })
  disabledByDirectory: boolean;

  /**
   * Итоговые роли (прямые и от департаментов, org-structure «Итоговые роли»). Не колонка: заполняет
   * `UsersService.attachEffectiveRoles` там, где загружается пользователь запроса.
   */
  @Exclude({ toPlainOnly: true })
  effectiveRoles?: RoleEntity[];

  /** Идентификатор пользователя у OIDC-провайдера клиента (`sub`); по нему находится пользователь при входе. */
  @Index({ unique: true })
  @Column({ type: String, nullable: true })
  @Exclude({ toPlainOnly: true })
  ssoSubject: string | null;

  /** Номер для уведомлений WhatsApp в формате E.164; задаёт только сам пользователь. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  @Exclude({ toPlainOnly: true })
  phone: string | null;

  /** Предпочитаемый канал уведомлений: `email` или `whatsapp`. */
  @Column({ type: 'varchar', length: 16, default: 'email' })
  @Exclude({ toPlainOnly: true })
  notificationChannel: 'email' | 'whatsapp';
}
